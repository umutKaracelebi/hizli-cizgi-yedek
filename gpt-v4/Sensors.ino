/*
  Sensors.ino - module code for ATLAS series

    Created on: Mar, 2026
    Edited by Mauricio Tovar
    
    ATLAS 1.4.3 © 2026 by EXOTIC TEAM MX is licensed under Creative Commons
    Attribution-NonCommercial-NoDerivatives 4.0 International. To view a copy of
    this license, visit https://creativecommons.org/licenses/by-nc-nd/4.0/

  This code is part of the ATLAS_1.4.3.ino original firmware.
*/

#define ADC_CHANNEL_4 0b0100
#define ADC_CHANNEL_6 0b0110
#define ADC_CHANNEL_7 0b0111
#define LINE_SENSORS_ADC_CHANNEL ADC_CHANNEL_4

#define MUX_SWITCH_MASK 0xF
#define ADC_CHANNEL_MASK 0xF
#define ADC_MAX_VALUE 0xFF
#define ADC_TIMEOUT_US 100UL

// calibration parameters
#define CALIBRATION_AVG_SAMPLES 8
#define CALIBRATION_COLLECTOR_SAMPLES 10

byte maxSensorValues[TOTAL_SENSORS];
byte minSensorValues[TOTAL_SENSORS];
byte sensorThreshold[TOTAL_SENSORS];
// Latched until explicit ADC reinitialization; callers must stop on a fault.
bool sensorReadFault = false;

void sensorsInit() {
  // set sensor MUX switch pins to output
  DDRC |= MUX_SWITCH_MASK;

  // Known single-conversion configuration: AVcc, left-adjusted 8-bit ADC4.
  ADCSRA = 0;
  ADCSRB = 0;
  ADMUX = (1 << REFS0) | (1 << ADLAR) | LINE_SENSORS_ADC_CHANNEL;
  // /16 at 16 MHz gives 1 MHz ADC clock. Clear pending ADIF, leave ADC on.
  ADCSRA = (1 << ADIF) | (1 << ADEN) | (1 << ADPS2);
  sensorReadFault = false;
  // Datasheet: first conversion takes 25 ADC clocks, normal ones take 13.
  // Discard this warm-up conversion; these are not measured physical timings.
  readADC();
}

void setADCChannel(byte channel) {
  ADMUX = (ADMUX & ~ADC_CHANNEL_MASK) | (channel & ADC_CHANNEL_MASK);
}

byte readADC() {
  if (sensorReadFault) return 0;

  const unsigned long startedAt = micros();
  ADCSRA |= (1 << ADSC);  // ADC remains enabled between conversions
  while (bit_is_set(ADCSRA, ADSC)) {
    if ((unsigned long)(micros() - startedAt) >= ADC_TIMEOUT_US) {
      sensorReadFault = true;
      ADCSRA &= ~(1 << ADEN);  // abort the stuck conversion on fault only
      return 0;
    }
  }

  return ADCH;  // return ADC conversion
}

void readRawSensors() {
  // line sensors reading loop
  for (byte i = 0; i < TOTAL_SENSORS && !sensorReadFault; i++) {
    // set sensors MUX switch output configuration
    PORTC = (PORTC & ~MUX_SWITCH_MASK) | i;

    // MUX kanal degisiminden sonraki ilk ADC sonucu onceki kanalın
    // sample-and-hold kalintisini tasiyabilir. Ilk donusumu atarak tek
    // donguluk sahte sensor goruntulerini azalt.
    readADC();
    if (sensorReadFault) break;
    const byte ADCValue = readADC();
    if (sensorReadFault) break;

    sensorValues[i] = invertSensorReads ? ADC_MAX_VALUE - ADCValue : ADCValue;
  }
  // Never expose a partial scan or invert a failed read into a full-scale value.
  if (sensorReadFault) {
    for (byte i = 0; i < TOTAL_SENSORS; i++) sensorValues[i] = 0;
    isOnLine = false;
    activeSensorsCount = 0;
  }
}

void readSampledSensors() {
  unsigned int sumSensorValues[TOTAL_SENSORS];  // temporal sum of each sensor samples

  // set sum values to zero
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    sumSensorValues[i] = 0;
  }

  for (byte j = 0; j < CALIBRATION_AVG_SAMPLES; j++) {
    // update raw sensor values
    readRawSensors();
    if (sensorReadFault) return;

    // add readings to sum of each sensor
    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      sumSensorValues[i] += sensorValues[i];
    }
  }

  // update sensor values with sum average
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    sensorValues[i] = sumSensorValues[i] / CALIBRATION_AVG_SAMPLES;
  }
}

void updateMaxMinSensorValues() {
  byte highestSample[TOTAL_SENSORS];  // temporal highest collector sample for each sensor
  byte lowestSample[TOTAL_SENSORS];   // temporal lowest collector sample for each sensor

  // samples collector
  for (byte j = 0; j < CALIBRATION_COLLECTOR_SAMPLES; j++) {
    readSampledSensors();
    if (sensorReadFault) return;

    for (byte i = 0; i < TOTAL_SENSORS; i++) {
      // update maximum collected value
      if ((j == 0) || (sensorValues[i] > highestSample[i])) {
        highestSample[i] = sensorValues[i];
      }

      // update minimum collected value
      if ((j == 0) || (sensorValues[i] < lowestSample[i])) {
        lowestSample[i] = sensorValues[i];
      }
    }
  }

  // update the min and max values
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    // update maximum only if the min of all collected readings was still higher than it
    // (we got all collected readings in a row higher than the existing maximum)
    if (lowestSample[i] > maxSensorValues[i]) {
      maxSensorValues[i] = lowestSample[i];
    }

    // update minimum only if the max of all collected readings was still lower than it
    // (we got all collected readings in a row lower than the existing minimum)
    if (highestSample[i] < minSensorValues[i]) {
      minSensorValues[i] = highestSample[i];
    }
  }
}

void resetCalibrationValues() {
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    maxSensorValues[i] = 0;
    minSensorValues[i] = ADC_MAX_VALUE;
  }
}

void calibrateSensors() {
  setLED_2(1);
  delay(250);
  setLED_2(0);
  delay(250);

  resetCalibrationValues();

  bool led_flag = true;

  //  end calibration trigger
  while (!readButton_1() && !readButton_2()) {
    setLED_0(invertSensorReads ? led_flag : 0);
    setLED_2(invertSensorReads ? 0 : led_flag);
    setLED_1(invertSensorReads ? led_flag : 0);
    led_flag = !led_flag;

    updateMaxMinSensorValues();
    if (sensorReadFault) {
      setLEDS(0);
      return;
    }
  }

  getSensorThreshold();
  setLEDS(0);
  delay(250);

  confirmAnimation(250, 2);
}

void getSensorThreshold() {
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const int contrast = (int)maxSensorValues[i] - (int)minSensorValues[i];
    if (contrast <= 0 || contrast < CAL_MIN_CONTRAST) {
      sensorThreshold[i] = maxSensorValues[i];
      continue;
    }
    const uint16_t scaled = (uint16_t)contrast * (uint16_t)SENSORS_THRESHOLD_PCT;
    sensorThreshold[i] = minSensorValues[i] + scaled / 100U;
  }
}

// TEAM: kalibrasyon kapisi. Her sensor icin (max-min) kontrasti en az
// CAL_MIN_CONTRAST olmali; yoksa kalibrasyon gecersiz sayilir ve run()
// baslamaz. (Buton basiliyken orneklemin atlanmasi veya hic salinim
// yapilmamasi gibi basarisiz kalibrasyonla kosa cikmayi onler.)
bool calibrationValid() {
  if (sensorReadFault) return false;
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    if ((int)maxSensorValues[i] - (int)minSensorValues[i] < CAL_MIN_CONTRAST) {
      return false;
    }
  }
  return true;
}

void readCalibratedSensors() {
  // update actual raw sensor readings
  readRawSensors();
  if (sensorReadFault) return;

  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    const int contrast = (int)maxSensorValues[i] - (int)minSensorValues[i];
    if (contrast <= 0 || contrast < CAL_MIN_CONTRAST ||
        sensorThreshold[i] < minSensorValues[i] ||
        sensorThreshold[i] >= maxSensorValues[i]) {
      sensorValues[i] = 0;
      continue;
    }
    const uint16_t range = maxSensorValues[i] - sensorThreshold[i];

    if (sensorValues[i] > sensorThreshold[i]) {
      if (sensorValues[i] < maxSensorValues[i]) {
        // scale value to fixed range if raw sensor value is higher than threshold and lower than maximum
        // Unsigned 16-bit multiplication is safe: at most 255 * 255 = 65025.
        const uint16_t scaled = (uint16_t)(sensorValues[i] - sensorThreshold[i]) * (uint16_t)ADC_MAX_VALUE;
        sensorValues[i] = scaled / range;
      } else {
        sensorValues[i] = ADC_MAX_VALUE;  // set to 255 if raw sensor value is higher than maximum calibrated value
      }
    } else {
      sensorValues[i] = 0;  // set to zero if raw sensor value is lower than threshold
    }
  }
}

unsigned int getLinePosition() {
  uint32_t wtd = 0;  // temporal sum of weighted sensor values
  uint16_t sum = 0;  // at most TOTAL_SENSORS * 255
  isOnLine = false;  // set line is not on sensors range at the start of line position calculation
  activeSensorsCount = 0;

  // get calibrated sensor read values
  readCalibratedSensors();

  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    // add to sum if actual sensor value is higher to zero
    if (sensorValues[i]) {
      isOnLine = true;  // updates to true if at least one sensor detects the line
      activeSensorsCount++;
      wtd += (uint32_t)sensorValues[i] * i * 1000;
      sum += sensorValues[i];
    }
  }

  // Sensor zero alone is a valid position of zero, distinguished by isOnLine.
  return sum ? wtd / sum : 0;
}

void printCalibrationValues() {
  Serial.print("MAX:\t");
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    Serial.print(maxSensorValues[i]);
    Serial.print("\t");
  }
  Serial.println();
  Serial.print("MIN:\t");
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    Serial.print(minSensorValues[i]);
    Serial.print("\t");
  }
  Serial.println();
  Serial.print("TH:\t");
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    Serial.print(sensorThreshold[i]);
    Serial.print("\t");
  }
  Serial.println();
}

void readOtherADCs() {
  ADC6_value = 0;
  ADC7_value = 0;
  if (sensorReadFault) return;

  setADCChannel(ADC_CHANNEL_6);
  readADC();  // discard the first conversion after changing ADC MUX
  if (!sensorReadFault) ADC6_value = readADC();

  if (!sensorReadFault) {
    setADCChannel(ADC_CHANNEL_7);
    readADC();  // discard the first conversion after changing ADC MUX
    if (!sensorReadFault) ADC7_value = readADC();
  }

  setADCChannel(LINE_SENSORS_ADC_CHANNEL);
  // readRawSensors discards the first ADC4 conversion before storing a sample.
  if (sensorReadFault) {
    ADC6_value = 0;
    ADC7_value = 0;
  }
}

//  ======================
//  D E B U G   T O O L S
//  ======================

void printSensorValues() {
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    Serial.print(sensorValues[i]);
    Serial.print("\t");
  }
  Serial.println();
}