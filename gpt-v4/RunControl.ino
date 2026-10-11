/*
  RunControl.ino - gpt-takim stabilite odakli kontrol katmani

  Tasarim ilkeleri:
    - Kesikli cizgi, viraj kaybi ve kesismeyi ayri durumlar olarak ele alir.
    - Tek sensorluk/yabanci cizgi goruntusunu aninda takip etmeye baslamaz.
    - Cizgi yeniden yakalandiginda PD turev darbesi olusturmaz.
    - Cizgi kaybinda sinirsiz ileri pivot yerine sinirli iki yonlu arama yapar.
*/

#define LEFT 0
#define RIGHT 1

// Run state
bool isRunning;

// Time
unsigned long previousLooptime_us;
unsigned long startTime;
unsigned long elapsedTime;
unsigned long controlDeltaUs = DERIVATIVE_REFERENCE_US;
unsigned long lastControlSampleUs;
volatile unsigned long controlMaxExecutionUs = 0;
volatile unsigned long controlOverrunCount = 0;
unsigned long stopHighSince = 0;
bool stopHighPending = false;

// Line control
int previousError;
bool lastDetectedSide;
bool isOnLine;
unsigned long offlineStartTime;

// Offline episode state
bool offlineEpisodeActive = false;
bool offlineIsDash = false;
bool offlineSearchSide = LEFT;
unsigned int lastOnLinePosition = 0;
int lastLinePWM = 0;
byte reacquireCount = 0;
unsigned int reacquirePosition = 0;
bool hasLineHistory = false;
bool straightConfidenceActive = false;
unsigned long straightConfidenceSince = 0;
bool offlineFastDash = false;
int offlineBridgePWM = 0;
unsigned long offlineBridgeTimeMs = OFFLINE_GAP_BRIDGE_MS;
byte edgeHintCount = 0;
bool edgeHintSide = LEFT;

// Intersection / loop crossing state
bool inIntersection = false;
byte intersectionConfirmCount = 0;
bool intersectionPassActive = false;
bool intersectionArmed = true;
bool intersectionNormalLineTiming = false;
unsigned long intersectionNormalLineStartTime = 0;
unsigned long intersectionPassStartTime = 0;
unsigned long intersectionRearmAfterTime = 0;

// PWM
int velocityPWM = BASE_VELOCITY_PWM;
int velPWMDecrement;
int outputPWML;
int outputPWMR;
int outputPWMImp = IMPELLER_PWM;

// Stop phase
bool stopBrake_flag = false;
unsigned long stopBrakeStartTime;
int stopInitialPWML = 0;
int stopInitialPWMR = 0;

void runInit() {
  enableMotorDrivers();
  setPWM_MotorL(0);
  setPWM_MotorR(0);

  previousError = 0;
  lastDetectedSide = LEFT;

  offlineEpisodeActive = false;
  offlineIsDash = false;
  offlineSearchSide = LEFT;
  lastOnLinePosition = 0;
  lastLinePWM = 0;
  reacquireCount = 0;
  reacquirePosition = 0;
  hasLineHistory = false;
  straightConfidenceActive = false;
  offlineFastDash = false;
  offlineBridgePWM = 0;
  offlineBridgeTimeMs = OFFLINE_GAP_BRIDGE_MS;
  edgeHintCount = 0;
  isOnLine = false;
  isRunning = true;

  inIntersection = false;
  intersectionConfirmCount = 0;
  intersectionPassActive = false;
  intersectionArmed = true;
  intersectionNormalLineTiming = false;
  intersectionNormalLineStartTime = 0;
  intersectionPassStartTime = 0;
  intersectionRearmAfterTime = 0;

  stopBrake_flag = false;
  outputPWML = 0;
  outputPWMR = 0;
  outputPWMImp = IMPELLER_PWM;

  velPWMDecrement = velocityPWM;

  elapsedTime = 0;
  startTime = millis();
  currentTime = startTime;
  offlineStartTime = startTime;
  previousLooptime_us = micros();
  lastControlSampleUs = previousLooptime_us;
  controlDeltaUs = DERIVATIVE_REFERENCE_US;
  controlMaxExecutionUs = 0;
  controlOverrunCount = 0;
  stopHighPending = false;
}

void updatePWMDecrementRamps() {
  // Kosu baslangicinda tekerlekleri yumusat.
  if (!stopBrake_flag && velPWMDecrement) {
    if (elapsedTime >= RUN_VELOCITY_RAMP_TIME_MS) {
      velPWMDecrement = 0;
    } else {
      velPWMDecrement = velocityPWM -
                        (velocityPWM * elapsedTime / RUN_VELOCITY_RAMP_TIME_MS);
    }
  }

}

void writeControlOutputs() {
  if (outputPWML > CONTROL_MAX_PWM_FORWARD) outputPWML = CONTROL_MAX_PWM_FORWARD;
  else if (outputPWML < CONTROL_MAX_PWM_BACKWARD) outputPWML = CONTROL_MAX_PWM_BACKWARD;
  if (outputPWMR > CONTROL_MAX_PWM_FORWARD) outputPWMR = CONTROL_MAX_PWM_FORWARD;
  else if (outputPWMR < CONTROL_MAX_PWM_BACKWARD) outputPWMR = CONTROL_MAX_PWM_BACKWARD;
  setPWM_MotorL(outputPWML);
  setPWM_MotorR(outputPWMR);
  setPWM_Impeller(outputPWMImp);
}

void requestStop(bool immediate) {
  // Acil durum, sensor hatasi, kayip zaman asimi ve pivotta STOP:
  // ileri komut vermeden cikislari sifirla. Mekanik durma mesafesi olculmeli.
  if (immediate || outputPWML < 0 || outputPWMR < 0) {
    stopBrake_flag = true;
    isRunning = false;
    outputPWML = outputPWMR = outputPWMImp = 0;
    writeControlOutputs();
    disableMotorDrivers();
    setLEDS(0);
    return;
  }
  if (stopBrake_flag) return;
  stopBrake_flag = true;
  stopBrakeStartTime = currentTime;
  stopInitialPWML = outputPWML;
  stopInitialPWMR = outputPWMR;
  setLEDS(0);
}

void updateStopOutputs() {
  const unsigned long dt = currentTime - stopBrakeStartTime;
  if (!isRunning || dt >= STOP_BRAKE_TIME_MS) {
    requestStop(true);
    return;
  }
  // Secili hizdan DEGIL, durus anindaki gercek komuttan monoton azalt.
  const unsigned long remaining = STOP_BRAKE_TIME_MS - dt;
  outputPWML = (unsigned long)stopInitialPWML * remaining / STOP_BRAKE_TIME_MS;
  outputPWMR = (unsigned long)stopInitialPWMR * remaining / STOP_BRAKE_TIME_MS;
  writeControlOutputs();
}

void serviceRunControl() {
  if (!isRunning) return;
  currentTime = millis();
  if (readButton_1() && readButton_2()) {
    requestStop(true);
    return;
  }
  if (!stopBrake_flag) {
    if (readStartIdle()) {
      if (!stopHighPending) {
        stopHighPending = true;
        stopHighSince = currentTime;
      }
      if ((unsigned long)(currentTime - stopHighSince) >= STOP_SIGNAL_CONFIRM_MS)
        requestStop(false);
    } else {
      stopHighPending = false;
    }
  }
  if (!isRunning) return;
  const unsigned long nowUs = micros();
  const unsigned long dt = nowUs - previousLooptime_us;
  if (dt < CONTROL_LOOP_PERIOD_US) return;
  if (dt >= CONTROL_STALL_STOP_US) {
    requestStop(true);
    return;
  }
  previousLooptime_us = nowUs; // Gecikmede arka arkaya telafi dongusu YOK.
  elapsedTime = currentTime - startTime;
  updatePeriod();
  const unsigned long executionUs = micros() - nowUs;
  if (executionUs > controlMaxExecutionUs) controlMaxExecutionUs = executionUs;
  if (executionUs > CONTROL_LOOP_PERIOD_US) controlOverrunCount++;
}

// MEBSTART tek-sinyal durum makinesi.
// HIGH: bekleme/STOP, LOW: START veya kosu talebi.
void run() {
  bool started = false;

  while (!started) {
    // WAIT_IDLE: sinyalin gercekten HIGH'da sabit oldugunu dogrula.
    setLEDS(0);
    unsigned long highCount = 0;
    while (highCount < START_IDLE_CONFIRM_MS) {
      if (readStartIdle()) {
        highCount++;
      } else {
        highCount = 0;
      }
      delay(1);
    }

    // ARMED: hiz secimi ve LOW START kenari beklenir.
    unsigned long lowSince = 0;
    bool armedBlink = false;
    unsigned long lastBlink = millis();

    while (true) {
      const bool startHeld = startSignalLow();
      if (startHeld) {
        if (lowSince == 0) lowSince = millis();
        if (millis() - lowSince >= START_SIGNAL_CONFIRM_MS) break;
      } else {
        lowSince = 0;
      }

      if (millis() - lastBlink >= 500) {
        lastBlink = millis();
        armedBlink = !armedBlink;
        setLED_0(armedBlink);
      }

      if (readButton_1() && velocityPWM >= MIN_VELOCITY_PWM + VELOCITY_PWM_STEP) {
        setLED_1(1);
        velocityPWM -= VELOCITY_PWM_STEP;
        while (readButton_1()) delay(10);
        delay(100);
        setLED_1(0);
        lowSince = 0;
      } else if (readButton_2() && velocityPWM <= MAX_VELOCITY_PWM - VELOCITY_PWM_STEP) {
        setLED_1(1);
        velocityPWM += VELOCITY_PWM_STEP;
        while (readButton_2()) delay(10);
        delay(100);
        setLED_1(0);
        lowSince = 0;
      }
    }

    // PREVACUUM: surucu uyanik, tekerlekler sifirda, tribün 1 sn rampada.
    enableMotorDrivers();
    setPWM_MotorL(0);
    setPWM_MotorR(0);

    const unsigned long vacStart = millis();
    unsigned long highSince = 0;
    bool cancelled = false;

    while (millis() - vacStart < START_IMPELLER_RAMP_TIME_MS) {
      if (readButton_1() && readButton_2()) {
        requestStop(true);
        disableRobot();
        return;
      }
      const unsigned long vacuumElapsed = millis() - vacStart;
      setPWM_Impeller((int)((uint32_t)IMPELLER_PWM * vacuumElapsed /
                            START_IMPELLER_RAMP_TIME_MS));
      setLED_2((vacuumElapsed / 100) % 2);

      if (readStartIdle()) {
        if (highSince == 0) highSince = millis();
        if (millis() - highSince >= STOP_SIGNAL_CONFIRM_MS) {
          cancelled = true;
          break;
        }
      } else {
        highSince = 0;
      }
    }

    if (cancelled) {
      setPWM_MotorL(0);
      setPWM_MotorR(0);
      setPWM_Impeller(0);
      disableMotorDrivers();
      setLEDS(0);
      delay(100);
      continue;
    }

    // Son 80 ms'de gelen STOP'un RUN'a tasinmasina izin verme.
    if (readStartIdle() || (readButton_1() && readButton_2())) {
      requestStop(true);
      disableRobot();
      return;
    }
    setPWM_Impeller(IMPELLER_PWM);
    started = true;
  }

  setLEDS(1);
  isRunning = true;
  runInit();
  setPWM_Impeller(IMPELLER_PWM);

  while (isRunning) {
    serviceRunControl();
  }

  disableRobot();
}

bool isIntersectionPattern() {
  int minActiveIndex = -1;
  int maxActiveIndex = -1;
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    if (sensorValues[i]) {
      if (minActiveIndex == -1) minActiveIndex = i;
      maxActiveIndex = i;
    }
  }

  const bool leftWing = sensorValues[0] || sensorValues[1] || sensorValues[2];
  const bool rightWing = sensorValues[TOTAL_SENSORS - 3] ||
                         sensorValues[TOTAL_SENSORS - 2] ||
                         sensorValues[TOTAL_SENSORS - 1];
  const bool bothWings = leftWing && rightWing && activeSensorsCount >= 4;
  const bool wideSpan = minActiveIndex != -1 && minActiveIndex <= 3 &&
                        maxActiveIndex >= TOTAL_SENSORS - 4 && activeSensorsCount >= 5;
  // Tek taraf + merkez goruntusu loopun normal 90 derece kosesinde de
  // gorulebilir. Duz-gecis modu yalniz gercek genis/dik cakismada baslamali.
  return bothWings || wideSpan;
}

bool isNarrowLinePattern(byte maximumSpan) {
  int first = -1;
  int last = -1;
  for (byte i = 0; i < TOTAL_SENSORS; i++) {
    if (sensorValues[i]) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first >= 0 && last - first + 1 <= maximumSpan;
}

void updateIntersectionState(bool trustedLine) {
  // Bir kesismedeki genis goruntu loopun ic kosesinden tekrar gelebilir.
  // Kisa korumadan sonra zaman saymak yerine kesintisiz normal/dar cizgi
  // teyit edilir; bu sayede isaretli kucuk loopun yakin ikinci kesisimi de
  // yeniden algilanir.
  if (!intersectionArmed) {
    inIntersection = false;
    intersectionConfirmCount = 0;
    const bool normalNarrowLine = trustedLine && !offlineEpisodeActive &&
                                  isNarrowLinePattern(INTERSECTION_REARM_MAX_ACTIVE_SENSORS) &&
                                  !isIntersectionPattern();
    if ((unsigned long)(currentTime - intersectionRearmAfterTime) >= INTERSECTION_REARM_GUARD_MS && normalNarrowLine) {
      if (!intersectionNormalLineTiming) {
        intersectionNormalLineTiming = true;
        intersectionNormalLineStartTime = currentTime;
      }
      if ((unsigned long)(currentTime - intersectionNormalLineStartTime) >=
          INTERSECTION_REARM_STABLE_MS) {
        intersectionArmed = true;
        intersectionNormalLineTiming = false;
        intersectionNormalLineStartTime = 0;
      }
    } else {
      intersectionNormalLineTiming = false;
      intersectionNormalLineStartTime = 0;
    }
    return;
  }

  if (intersectionPassActive) {
    // Duz gecis basladiktan sonra desenin tekrar gorulmesi sureyi yenilemez.
    // Boylece loopun donus noktasinda kilit tekrar baslayamaz.
    return;
  }

  // Offline iken genis desen, yeniden yakalama kapisini atlayamaz.
  if (offlineEpisodeActive || !trustedLine) {
    intersectionConfirmCount = 0;
    inIntersection = false;
    return;
  }

  if (isIntersectionPattern()) {
    if (intersectionConfirmCount < INTERSECTION_CONFIRM_LOOPS) {
      intersectionConfirmCount++;
    }
    if (intersectionConfirmCount >= INTERSECTION_CONFIRM_LOOPS) {
      inIntersection = true;
      // Pass zamanlayicisi yalniz bir kez baslatilir; sonradan gorulen loop
      // kosesi bu zamani uzatamaz.
      intersectionPassActive = true;
      intersectionPassStartTime = currentTime;
    }
  } else {
    intersectionConfirmCount = 0;
    inIntersection = false;
  }
}

unsigned long getOfflineBridgeTimeMs() {
  return offlineBridgeTimeMs;
}

unsigned long calculateBridgeTimeMs(int pwm) {
  if (pwm <= OFFLINE_DASH_BRIDGE_REFERENCE_PWM) return OFFLINE_DASH_BRIDGE_MS;
  // Olculmus mesafe degil, PWM-zaman butcesi. Secili hiz arttikca
  // kor pencere kisalir; dusuk hizda 120 ms uzerine uzatilmaz.
  unsigned long bridgeTime =
      ((unsigned long)OFFLINE_DASH_BRIDGE_MS * OFFLINE_DASH_BRIDGE_REFERENCE_PWM +
       pwm / 2) / pwm;
  if (bridgeTime < OFFLINE_DASH_BRIDGE_MIN_MS) {
    bridgeTime = OFFLINE_DASH_BRIDGE_MIN_MS;
  }
  return bridgeTime;
}

void updatePeriod() {
  if (!isRunning) return;
  if (stopBrake_flag) {
    updateStopOutputs();
    return;
  }
  // Zaman asimi, ayni dongude gelen cizgi/kesisim ile iptal edilemez.
  if (offlineEpisodeActive &&
      (unsigned long)(currentTime - offlineStartTime) >= OFFLINE_FAILSAFE_MS) {
    requestStop(true);
    return;
  }
  const int previousBasePWM = velocityPWM - velPWMDecrement;
  updatePWMDecrementRamps();

  const unsigned int position = getLinePosition();
  if (sensorReadFault) {
    requestStop(true);
    return;
  }
  const unsigned long sampleUs = micros();
  controlDeltaUs = sampleUs - lastControlSampleUs;
  lastControlSampleUs = sampleUs;
  if (controlDeltaUs == 0) controlDeltaUs = CONTROL_LOOP_PERIOD_US;
  if (controlDeltaUs >= CONTROL_STALL_STOP_US) {
    requestStop(true);
    return;
  }
  const bool lineFound = isOnLine && position &&
                         position != (TOTAL_SENSORS - 1) * 1000;
  const bool widePattern = isIntersectionPattern();
  const bool plausibleLine = lineFound &&
      (widePattern || !hasLineHistory ||
       abs((int)position - (int)lastOnLinePosition) <= LINE_POSITION_JUMP_REJECT_BAND);

  // Reddedilen uc-only goruntu takip edilmez, ama iki tutarli okumadan
  // sonra arama yonune ipucu olur. Yabanci ucu duz kesik baglamina karistirma.
  if (isOnLine && !lineFound && (!offlineEpisodeActive || !offlineIsDash)) {
    const bool side = position > LINE_CENTER_POSITION;
    if (edgeHintCount == 0 || side != edgeHintSide) edgeHintCount = 0;
    edgeHintSide = side;
    if (edgeHintCount < 2) edgeHintCount++;
    if (edgeHintCount >= 2) {
      lastDetectedSide = side;
      if (offlineEpisodeActive) offlineSearchSide = side;
    }
  } else {
    edgeHintCount = 0;
  }

  // Tribün cizgi kaybi/kesisimden bagimsiz olarak RUN boyunca tam gucle acik.
  outputPWMImp = IMPELLER_PWM;

  updateIntersectionState(plausibleLine);

  // Kesisim girisinde kisa sure duz ilerle. Normal loop kosesi minimum
  // pencereden sonra gorulurse veya kucuk loopun dar/kenardaki kosesi erken
  // gorulurse kilidi birak; boylece robot donmesi gereken yerde duz gitmez.
  bool intersectionPassJustFinished = false;
  bool intersectionStraightLock = intersectionPassActive;
  if (intersectionPassActive) {
    const unsigned long passElapsed = currentTime - intersectionPassStartTime;
    const bool turnLineDetected = lineFound &&
        activeSensorsCount <= INTERSECTION_TURN_MAX_ACTIVE_SENSORS &&
        abs((int)position - LINE_CENTER_POSITION) >= INTERSECTION_TURN_RELEASE_ERROR;
    const bool earlyTurnLineDetected = lineFound &&
        activeSensorsCount <= INTERSECTION_TURN_MAX_ACTIVE_SENSORS &&
        passElapsed >= INTERSECTION_EARLY_TURN_RELEASE_MIN_MS &&
        abs((int)position - LINE_CENTER_POSITION) >= INTERSECTION_EARLY_TURN_RELEASE_ERROR;
    const bool minimumPassComplete =
        passElapsed >= INTERSECTION_ENTRY_STRAIGHT_MIN_MS;
    const bool maximumPassReached =
        passElapsed >= INTERSECTION_ENTRY_STRAIGHT_MAX_MS;

    if (earlyTurnLineDetected ||
        (minimumPassComplete && turnLineDetected) || maximumPassReached) {
      intersectionPassActive = false;
      intersectionStraightLock = false;
      intersectionPassJustFinished = true;
      inIntersection = false;
      intersectionArmed = false;
      intersectionNormalLineTiming = false;
      intersectionNormalLineStartTime = 0;
      intersectionRearmAfterTime = currentTime;
    }
  }

  // Yeniden yakalama kapisi: kayip sirasinda cizgi gorulmesi tek basina
  // yeterli degildir. Kesikli cizgide devam cizgisi merkez bandinda olmalidir.
  bool lineAccepted = lineFound;
  if (!offlineEpisodeActive && lineFound && !inIntersection &&
      !intersectionStraightLock && !intersectionPassJustFinished &&
      hasLineHistory &&
      abs((int)position - (int)lastOnLinePosition) > LINE_POSITION_JUMP_REJECT_BAND) {
    // Normal takipteki ani yanal sicrama, genellikle cizgi kopmasindan sonra
    // gorunen yabanci pist/geri donus cizgisidir. Once offline teyidine al.
    lineAccepted = false;
  }

  if (offlineEpisodeActive) {
    bool validReacquire = lineFound && !widePattern &&
                         isNarrowLinePattern(INTERSECTION_REARM_MAX_ACTIVE_SENSORS);
    if (offlineIsDash &&
        (unsigned long)(currentTime - offlineStartTime) <= getOfflineBridgeTimeMs() &&
        (!lineFound || abs((int)position - LINE_CENTER_POSITION) >= OFFLINE_DASH_REACQUIRE_BAND)) {
      validReacquire = false;
    }

    if (validReacquire) {
      if (reacquireCount && abs((int)position - (int)reacquirePosition) > OFFLINE_REACQUIRE_CONSISTENCY_BAND)
        reacquireCount = 0;
      reacquirePosition = position;
      if (reacquireCount < OFFLINE_MIN_CONFIRM_LOOPS) reacquireCount++;
      lineAccepted = reacquireCount >= OFFLINE_MIN_CONFIRM_LOOPS;
    } else {
      // Yabanci/kenar cizgisi veya bos okuma, ardisik teyit zincirini keser.
      reacquireCount = 0;
      lineAccepted = false;
    }
  }

  if (intersectionStraightLock) {
    // Kesisim/loop gecisinde yatay veya genis siyah alanin PID'yi baska kola
    // cevirmesine izin verme. Desen kaybolsa bile cikis koluna kadar duz gec.
    const int base = velocityPWM - velPWMDecrement;
    outputPWML = base;
    outputPWMR = base;
    previousError = 0;
    offlineStartTime = currentTime;
    offlineEpisodeActive = false;
    reacquireCount = 0;
    lastLinePWM = 0;
    // Cikis sonrasinda ani-konum filtresinin gercek ileri hatti reddetmemesi
    // icin kesismeden merkez referansi ile cik.
    lastOnLinePosition = LINE_CENTER_POSITION;
    hasLineHistory = true;
    straightConfidenceActive = false;

  } else if (lineAccepted) {
    const int error = (int)position - LINE_CENTER_POSITION;
    if (error < -500) lastDetectedSide = LEFT;
    else if (error > 500) lastDetectedSide = RIGHT;
    int deltaError = 0;
    if (!hasLineHistory || offlineEpisodeActive || intersectionPassJustFinished) {
      // Cizgi yeniden bulundu: onceki offline hatasi ile turev hesaplama.
      offlineEpisodeActive = false;
      reacquireCount = 0;
    } else {
      deltaError = error - previousError;
    }
    previousError = error;

    // KP/KD 0.001 hassasiyetle derleme aninda sabit noktaya cevrilir.
    // Gercek dt'ye gore normalize et; calisma aninda float islemi yok.
    const long kpMilli = (long)(KP * 1000.0f + 0.5f);
    const long kdMilli = (long)(KD * 1000.0f + 0.5f);
    const unsigned long dtUs = controlDeltaUs < CONTROL_LOOP_PERIOD_US ?
                               CONTROL_LOOP_PERIOD_US : controlDeltaUs;
    const long normalizedDelta = (long)deltaError * (long)DERIVATIVE_REFERENCE_US / (long)dtUs;
    long linePWM = ((long)error * kpMilli + normalizedDelta * kdMilli) / 1000L;
    if (linePWM > 1000) linePWM = 1000;
    else if (linePWM < -1000) linePWM = -1000;

    const int base = velocityPWM - velPWMDecrement;
    outputPWML = base + (int)linePWM;
    outputPWMR = base - (int)linePWM;

    lastLinePWM = (int)linePWM;
    lastOnLinePosition = position;
    hasLineHistory = true;
    offlineStartTime = currentTime;
    if (!widePattern && isNarrowLinePattern(INTERSECTION_TURN_MAX_ACTIVE_SENSORS) &&
        abs(error) <= OFFLINE_FAST_CENTER_BAND && abs(lastLinePWM) <= OFFLINE_FAST_STEER_MAX) {
      if (!straightConfidenceActive) {
        straightConfidenceActive = true;
        straightConfidenceSince = currentTime;
      }
    } else {
      straightConfidenceActive = false;
    }

  } else {
    // Kaybin ilk turunda baglami dondur. Sonraki turlarda rastgele sensor
    // goruntuleri siniflandirmayi degistiremez.
    if (!offlineEpisodeActive) {
      offlineEpisodeActive = true;
      offlineStartTime = currentTime;
      reacquireCount = 0;
      offlineSearchSide = lastDetectedSide;

      const int positionError = (int)lastOnLinePosition - LINE_CENTER_POSITION;
      offlineIsDash = hasLineHistory &&
                      abs(positionError) <= OFFLINE_DASH_CENTER_BAND &&
                      abs(lastLinePWM) <= OFFLINE_DASH_STEER_MAX;
      offlineFastDash = offlineIsDash && straightConfidenceActive &&
          (unsigned long)(currentTime - straightConfidenceSince) >= OFFLINE_FAST_STABLE_MS;
      offlineBridgePWM = velocityPWM - velPWMDecrement;
      if (offlineBridgePWM > previousBasePWM) offlineBridgePWM = previousBasePWM;
      if (offlineIsDash && !offlineFastDash && offlineBridgePWM > OFFLINE_DASH_FALLBACK_MAX_PWM)
        offlineBridgePWM = OFFLINE_DASH_FALLBACK_MAX_PWM;
      offlineBridgeTimeMs = offlineIsDash ? calculateBridgeTimeMs(offlineBridgePWM) : OFFLINE_GAP_BRIDGE_MS;
      straightConfidenceActive = false;
    }

    const unsigned long offlineElapsedTime = currentTime - offlineStartTime;

    const unsigned long bridgeTime = getOfflineBridgeTimeMs();
    if (offlineElapsedTime <= bridgeTime) {
      int holdSteer = 0;
      if (offlineIsDash) {
        holdSteer = (long)lastLinePWM * (int)(bridgeTime - offlineElapsedTime) /
                    (int)bridgeTime;
        if (holdSteer > OFFLINE_DASH_HOLD_STEER_MAX) {
          holdSteer = OFFLINE_DASH_HOLD_STEER_MAX;
        } else if (holdSteer < -OFFLINE_DASH_HOLD_STEER_MAX) {
          holdSteer = -OFFLINE_DASH_HOLD_STEER_MAX;
        }
      }

      const int base = offlineBridgePWM; // Boslukta hizlanma veya rampaya devam yok.
      outputPWML = base + holdSteer;
      outputPWMR = base - holdSteer;

    } else {
      // Cizgi hala yoksa ileri kacmadan yerinde, iki yonlu ve sinirli tara.
      const unsigned long searchElapsed = offlineElapsedTime - bridgeTime;
      bool searchDirection = offlineSearchSide;
      // Ilk tarama T; sonraki yarim taramalar 2T: +A -> -A -> +A.
      if (searchElapsed >= OFFLINE_SEARCH_PHASE_MS &&
          (((searchElapsed - OFFLINE_SEARCH_PHASE_MS) / (2UL * OFFLINE_SEARCH_PHASE_MS)) % 2) == 0) {
        searchDirection = !searchDirection;
      }

      if (searchDirection == LEFT) {
        outputPWML = -OFFLINE_SEARCH_PWM;
        outputPWMR = OFFLINE_SEARCH_PWM;
      } else {
        outputPWML = OFFLINE_SEARCH_PWM;
        outputPWMR = -OFFLINE_SEARCH_PWM;
      }
    }
  }

  writeControlOutputs();
}

void disableRobot() {
  requestStop(true);

  while (true) {
    setLED_0(1);
    setLED_1(1);
    delay(50);
    setLED_0(0);
    setLED_1(0);
    delay(1000);
  }
}