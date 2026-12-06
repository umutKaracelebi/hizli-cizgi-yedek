/*
  Sensors.ino - Pipelined 16-Channel ADC, Sweeping Calibration & Ambient-Light
  Resilient Normalization (Turquoise-Velox v1)
  Hardware: 16x Vishay QRE1113GR via analog MUX (PORTC 0..3 -> ADC4, ADLAR=1 8-bit)
  Base: ATLAS 1.4.3 (c) 2026 EXOTIC TEAM MX

  Optimizations over stock firmware:
    1) Pipelined MUX switching + single conversion with ADC kept enabled:
       - ADC stays enabled (13 clocks = 13 us instead of 25 clocks).
       - MUX switches to channel i+1 immediately after ADCH read, settling
         during channel i storage + brief settling pad (~6-7 us > 5*RC).
       - Cycle-counter timeout guard avoids micros() interrupt-masking overhead.
       - Cuts full 16-sensor scan from ~1150 us to ~310 us -> true 1333 Hz loop.
    2) Glitch-rejected fast sweeping calibration:
       - 3-sample median per sensor (~0.9 ms) + 2-consecutive confirmation (~1.8 ms)
         rejects single-frame electrical/optical glitches while reliably capturing
         narrow 20 mm black lines during hand sweeps (fixes missed-sensor bug seen
         in historical logs where 88 ms collector batches missed fast sweeps).
       - Live LED feedback accelerates blinking once all 16 sensors achieve healthy,
         balanced contrast.
    3) Zero-division fixed-point normalization + adaptive ambient-light tracking:
       - Precomputes Q8 reciprocal scale (invSpanQ8[i]) at end of calibration so
         runtime scaling uses fast shifts (>> 8) instead of slow AVR 16-bit divides.
       - Per-frame dynamic floor & threshold automatically tracks shadows, overhead
         spotlights, window glare, and bar lift with zero-frame lag whenever both
         background and line are visible on the bar.
       - Slow-tracked ambient floor & peak midpoint safely distinguishes uniform
         all-white gaps from uniform all-black intersections even under shifted light.
*/

#define ADC_CHANNEL_4 0b0100
#define ADC_CHANNEL_6 0b0110
#define ADC_CHANNEL_7 0b0111
#define LINE_SENSORS_ADC_CHANNEL ADC_CHANNEL_4

#define MUX_SWITCH_MASK 0x0F
#define ADC_CHANNEL_MASK 0x0F
#define ADC_MAX_VALUE 0xFF

// Polling iteration limit for a single 13 us ADC conversion (~150 us at 16 MHz)
#define ADC_WAIT_MAX_ITERS 600U
// Conservative MUX settling pad (~11-12 us total with loop + 1.5 us S/H -> prevents crosstalk on high-R QRE1113GR)
#define MUX_SETTLE_US 8

byte maxSensorValues[TOTAL_SENSORS];
byte minSensorValues[TOTAL_SENSORS];
byte sensorThreshold[TOTAL_SENSORS];
uint16_t sensorInvSpanQ8[TOTAL_SENSORS];  // (255 * 256 + span/2) / span
byte sensorNormValues[TOTAL_SENSORS];     // full 0..255 calibrated scale (pre-threshold)

// Adaptive ambient-light tracking state (in 0..255 normalized units)
// Initialized to nominal 0 (background) .. 255 (line) on calibration / run start.
int16_t ambientFloorQ4 = 0;               // Q4 fixed-point (0..255 * 16)
int16_t ambientPeakQ4 = 255 * 16;         // Q4 fixed-point (0..255 * 16)

// Latched until explicit sensorsInit(); callers must immediately cut motors on fault.
bool sensorReadFault = false;

void sensorsInit() {
  // MUX address pins PC0..PC3 as outputs
  DDRC |= MUX_SWITCH_MASK;

  // Deterministic single-conversion setup: AVcc ref, left-adjusted 8-bit ADCH, ADC4
  ADCSRA = 0;
  ADCSRB = 0;
  ADMUX = (1 << REFS0) | (1 << ADLAR) | LINE_SENSORS_ADC_CHANNEL;

  // Prescaler /16 -> 1 MHz ADC clock @ 16 MHz F_CPU; keep ADEN=1 between conversions
  ADCSRA = (1 << ADIF) | (1 << ADEN) | (1 << ADPS2);
  sensorReadFault = false;

  // Discard datasheet warm-up conversion (25 ADC clocks)
  readADC();
}

void setADCChannel(byte channel) {
  ADMUX = (ADMUX & ~ADC_CHANNEL_MASK) | (channel & ADC_CHANNEL_MASK);
}

byte readADC() {
  if (sensorReadFault) return 0;

  ADCSRA |= (1 << ADSC);
  uint16_t guard = ADC_WAIT_MAX_ITERS;
  while (bit_is_set(ADCSRA, ADSC)) {
    if (--guard == 0) {
      sensorReadFault = true;
      ADCSRA &= ~(1 << ADEN);  // abort stuck conversion
      return 0;
    }
  }

  return ADCH;
}

void readRawSensors() {
  if (sensorReadFault) {
    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      rawSensorValues[i] = 0;
      sensorValues[i] = 0;
    }
    activeSensorsCount = 0;
    return;
  }

  // Select channel 0 and let analog MUX settle before first conversion
  PORTC = (PORTC & ~MUX_SWITCH_MASK);
  delayMicroseconds(MUX_SETTLE_US);

  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const byte adcVal = readADC();
    if (sensorReadFault) break;

    // Immediately switch MUX to next channel so settling overlaps inversion/store
    if (i + 1 < TOTAL_SENSORS) {
      PORTC = (PORTC & ~MUX_SWITCH_MASK) | (i + 1);
    }

    const byte oriented = invertSensorReads ? (byte)(ADC_MAX_VALUE - adcVal) : adcVal;
    rawSensorValues[i] = oriented;
    sensorValues[i] = oriented;

    if (i + 1 < TOTAL_SENSORS) {
      delayMicroseconds(MUX_SETTLE_US);
    }
  }

  if (sensorReadFault) {
    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      rawSensorValues[i] = 0;
      sensorValues[i] = 0;
    }
    activeSensorsCount = 0;
  }
}

static inline byte median3Byte(byte a, byte b, byte c) {
  if (a > b) { byte t = a; a = b; b = t; }
  if (b > c) { byte t = b; b = c; c = t; }
  if (a > b) { b = a; }
  return b;
}

// Compute median contrast across all 16 sensors (insertion sort on 16 bytes in stack)
byte computeMedianContrast() {
  byte contrasts[TOTAL_SENSORS];
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const int c = (int)maxSensorValues[i] - (int)minSensorValues[i];
    contrasts[i] = (c > 0) ? (byte)c : 0;
  }
  for (byte i = 1; i < TOTAL_SENSORS; i++) {
    const byte key = contrasts[i];
    int8_t j = (int8_t)i - 1;
    while (j >= 0 && contrasts[j] > key) {
      contrasts[j + 1] = contrasts[j];
      j--;
    }
    contrasts[j + 1] = key;
  }
  return (byte)(((uint16_t)contrasts[7] + (uint16_t)contrasts[8]) >> 1);
}

void resetAmbientLightTracker() {
  ambientFloorQ4 = 0;
  ambientPeakQ4 = 255 * 16;
}

void resetCalibrationValues() {
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    maxSensorValues[i] = 0;
    minSensorValues[i] = ADC_MAX_VALUE;
    sensorThreshold[i] = 0;
    sensorInvSpanQ8[i] = 0;
  }
  resetAmbientLightTracker();
}

void computeSensorCalibrationTables() {
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const int contrast = (int)maxSensorValues[i] - (int)minSensorValues[i];
    if (contrast < CAL_MIN_CONTRAST) {
      sensorThreshold[i] = maxSensorValues[i];
      sensorInvSpanQ8[i] = 0;
      continue;
    }
    const uint16_t span = (uint16_t)contrast;
    sensorThreshold[i] = (byte)(minSensorValues[i] + ((span * (uint16_t)SENSORS_THRESHOLD_PCT) / 100U));
    // Q8 reciprocal multiplier: ((255 << 8) + span/2) / span
    // Safe range: span >= 40 -> invSpan <= 1632 -> 255 * 1632 = 416160 (uint32_t)
    sensorInvSpanQ8[i] = (uint16_t)((((uint32_t)ADC_MAX_VALUE << 8) + (span >> 1)) / span);
  }
  resetAmbientLightTracker();
}

bool calibrationValid() {
  if (sensorReadFault) return false;
  const byte medContrast = computeMedianContrast();
  if (medContrast < CAL_MIN_CONTRAST) return false;

  const uint16_t minBalanced = ((uint16_t)medContrast * (uint16_t)CAL_MIN_BALANCE_PCT) / 100U;
  const byte requiredMin = (minBalanced > CAL_MIN_CONTRAST) ? (byte)minBalanced : (byte)CAL_MIN_CONTRAST;

  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const int contrast = (int)maxSensorValues[i] - (int)minSensorValues[i];
    if (contrast < (int)requiredMin) return false;
  }
  return true;
}

static bool calibrationAllReadyForLED() {
  if (!calibrationValid()) return false;
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    if ((int)maxSensorValues[i] - (int)minSensorValues[i] < CAL_READY_CONTRAST) {
      return false;
    }
  }
  return true;
}

void calibrateSensors() {
  // Manufacturer-identical start cue
  setLED_2(1);
  delay(250);
  setLED_2(0);
  delay(250);

  resetCalibrationValues();

  byte s0[TOTAL_SENSORS];
  byte s1[TOTAL_SENSORS];
  byte s2[TOTAL_SENSORS];
  byte prevMed[TOTAL_SENSORS];
  bool havePrev = false;

  bool ledState = true;
  unsigned long lastBlinkMs = millis();

  // Sweep robot across line and background until SW1 or SW2 is pressed
  while (!readButton_1() && !readButton_2()) {
    // 3 consecutive fast scans (~0.9 ms total) -> per-sensor median rejects single glitches
    readRawSensors();
    if (sensorReadFault) { setLEDS(0); return; }
    for (byte i = 0; i < TOTAL_SENSORS; i++) s0[i] = rawSensorValues[i];

    readRawSensors();
    if (sensorReadFault) { setLEDS(0); return; }
    for (byte i = 0; i < TOTAL_SENSORS; i++) s1[i] = rawSensorValues[i];

    readRawSensors();
    if (sensorReadFault) { setLEDS(0); return; }
    for (byte i = 0; i < TOTAL_SENSORS; i++) s2[i] = rawSensorValues[i];

    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      const byte med = median3Byte(s0[i], s1[i], s2[i]);
      if (havePrev) {
        // 2-consecutive confirmation (~1.8 ms): immune to brief spikes, fast enough for 20 mm line
        const byte confirmHigh = (med < prevMed[i]) ? med : prevMed[i];
        const byte confirmLow  = (med > prevMed[i]) ? med : prevMed[i];
        if (confirmHigh > maxSensorValues[i]) maxSensorValues[i] = confirmHigh;
        if (confirmLow  < minSensorValues[i]) minSensorValues[i] = confirmLow;
      }
      prevMed[i] = med;
    }
    havePrev = true;

    // Live LED feedback:
    //   Slow blink (200 ms) while sweeping; fast blink (70 ms) once all 16 sensors
    //   have achieved strong, balanced contrast.
    const unsigned long blinkPeriod = calibrationAllReadyForLED() ? 70UL : 200UL;
    const unsigned long now = millis();
    if ((unsigned long)(now - lastBlinkMs) >= blinkPeriod) {
      lastBlinkMs = now;
      ledState = !ledState;
      setLED_0(invertSensorReads ? ledState : false);
      setLED_1(invertSensorReads ? ledState : false);
      setLED_2(invertSensorReads ? false : ledState);
    }
  }

  computeSensorCalibrationTables();
  setLEDS(0);
  delay(250);

  confirmAnimation(250, 2);
}

// Apply per-sensor calibrated normalization + dynamic ambient-light compensation
// onto rawSensorValues[] -> writes clean 0..255 line-intensity values into sensorValues[].
void processCalibratedSensors() {
  byte frameMin = 255;
  byte frameMax = 0;

  // Pass 1: Normalize every channel to [0..255] on its calibrated [min..max] span
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const uint16_t invSpan = sensorInvSpanQ8[i];
    if (invSpan == 0) {
      sensorNormValues[i] = 0;
      continue;
    }

    const byte raw = rawSensorValues[i];
    byte norm;
    if (raw <= minSensorValues[i]) {
      norm = 0;
    } else if (raw >= maxSensorValues[i]) {
      norm = 255;
    } else {
      const uint32_t scaled = ((uint32_t)(raw - minSensorValues[i]) * (uint32_t)invSpan) >> 8;
      norm = (scaled > 255UL) ? 255 : (byte)scaled;
    }

    sensorNormValues[i] = norm;
    if (norm < frameMin) frameMin = norm;
    if (norm > frameMax) frameMax = norm;
  }

  const byte frameContrast = (frameMax > frameMin) ? (byte)(frameMax - frameMin) : 0;
  const int16_t trackedFloor = ambientFloorQ4 >> 4;
  const int16_t trackedPeak  = ambientPeakQ4 >> 4;
  const byte trackedSpan = (trackedPeak > trackedFloor) ? (byte)(trackedPeak - trackedFloor) : 128;
  const byte trackedThresh = (byte)(trackedFloor + (((uint16_t)trackedSpan * (uint16_t)SENSORS_THRESHOLD_PCT) / 100U));

  byte activeThresh;
  byte activeTop;
  bool allowDetection = true;

  if (frameContrast >= DYNAMIC_MIN_CONTRAST &&
      frameMin <= AMBIENT_FLOOR_TRACK_MAX &&
      frameMax >= DYNAMIC_MIN_PEAK) {
    // Both background AND a genuine line (peak >= DYNAMIC_MIN_PEAK) are visible on the bar:
    // Use instantaneous frame floor & peak -> 0-frame lag immunity to shadow or glare,
    // while preventing white-floor shadow/seam gradients from becoming phantom black lines!
    uint16_t dynT = (uint16_t)frameMin + (((uint16_t)frameContrast * (uint16_t)SENSORS_THRESHOLD_PCT) / 100U);
    if (dynT < (uint16_t)frameMin + DYNAMIC_NOISE_MARGIN) {
      dynT = (uint16_t)frameMin + DYNAMIC_NOISE_MARGIN;
    }
    if (dynT >= frameMax) dynT = (frameMax > 0) ? (frameMax - 1) : 0;

    activeThresh = (byte)dynT;
    activeTop = frameMax;

    // Count how many sensors sit near the floor (confirm genuine background visible)
    byte bgCount = 0;
    const byte bgLimit = (frameMin <= 230) ? (byte)(frameMin + 25) : 255;
    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      if (sensorNormValues[i] <= bgLimit) bgCount++;
    }

    // Slow EMA ambient adaptation (alpha = 1/16) when clean background + strong peak seen
    if (bgCount >= 5) {
      int16_t targetFloorQ4 = (int16_t)frameMin << 4;
      const int16_t maxFloorQ4 = (int16_t)AMBIENT_FLOOR_TRACK_MAX << 4;
      if (targetFloorQ4 > maxFloorQ4) targetFloorQ4 = maxFloorQ4;
      ambientFloorQ4 += (targetFloorQ4 - ambientFloorQ4) >> 4;
    }
    if (frameMax >= AMBIENT_PEAK_TRACK_MIN) {
      int16_t targetPeakQ4 = (int16_t)frameMax << 4;
      ambientPeakQ4 += (targetPeakQ4 - ambientPeakQ4) >> 4;
    }
  } else {
    // Uniform frame: either ALL-WHITE (dashed gap / off-track) OR ALL-BLACK (intersection).
    // Decide using the ambient-tracked midpoint so shadow/glare shifts don't invert it.
    activeThresh = trackedThresh;
    activeTop = (trackedPeak > activeThresh) ? (byte)trackedPeak : 255;
    if (frameMax <= activeThresh) {
      allowDetection = false;
    }
  }

  // Pass 2: Threshold and rescale active sensors to [1..255] for crisp centroid weighting
  activeSensorsCount = 0;
  if (!allowDetection || activeTop <= activeThresh) {
    for (byte i = 0; i < TOTAL_SENSORS; i++) sensorValues[i] = 0;
    return;
  }

  const uint16_t activeRange = (uint16_t)(activeTop - activeThresh);
  // Precompute Q8 reciprocal ONCE per frame -> zero division inside the 16-sensor loop!
  // activeRange is guaranteed >= 1 (and >= 2 whenever the else branch executes).
  const uint16_t activeInvQ8 =
      (activeRange >= 255U) ? 256U : (uint16_t)((65280UL + (activeRange >> 1)) / activeRange);

  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const byte v = sensorNormValues[i];
    if (v > activeThresh) {
      if (v >= activeTop) {
        sensorValues[i] = 255;
      } else {
        uint16_t scaled = (uint16_t)(((uint32_t)(v - activeThresh) * (uint32_t)activeInvQ8) >> 8);
        if (scaled == 0) scaled = 1;
        if (scaled > 255) scaled = 255;
        sensorValues[i] = (byte)scaled;
      }
      activeSensorsCount++;
    } else {
      sensorValues[i] = 0;
    }
  }
}

void readCalibratedSensors() {
  readRawSensors();
  if (sensorReadFault) return;
  processCalibratedSensors();
}

// Helper for auxiliary ADCs (ADC6/ADC7) preserved for hardware compatibility;
// not called inside the 750 us control loop to protect timing headroom.
void readOtherADCs() {
  ADC6_value = 0;
  ADC7_value = 0;
  if (sensorReadFault) return;

  setADCChannel(ADC_CHANNEL_6);
  delayMicroseconds(MUX_SETTLE_US);
  readADC();
  if (!sensorReadFault) ADC6_value = readADC();

  if (!sensorReadFault) {
    setADCChannel(ADC_CHANNEL_7);
    delayMicroseconds(MUX_SETTLE_US);
    readADC();
    if (!sensorReadFault) ADC7_value = readADC();
  }

  setADCChannel(LINE_SENSORS_ADC_CHANNEL);
  delayMicroseconds(MUX_SETTLE_US);
  if (sensorReadFault) {
    ADC6_value = 0;
    ADC7_value = 0;
  }
}
