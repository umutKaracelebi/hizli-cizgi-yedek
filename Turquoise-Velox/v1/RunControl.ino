/*
  RunControl.ino - MEBSTART State Machine & Deterministic Control Loop
  Turquoise-Velox v1

  MEBSTART / Kumanda Behavior (preserved 100%):
    WAIT_IDLE (D4 HIGH/5V stable 50 ms)
      -> ARMED (LED0 blinks 500 ms; SW1 -10 PWM, SW2 +10 PWM)
      -> Kumanda 1st press (D4 LOW/0V stable 60 ms)
      -> PREVACUUM (1000 ms impeller ramp, wheels=0, LED2 blinks 100 ms;
                    cancellable back to WAIT_IDLE by STOP; SW1+SW2 -> lockout)
      -> RUN (all 3 LEDs ON; 150 ms wheel launch ramp; impeller continuous full PWM)
      -> Kumanda 2nd press (D4 HIGH/5V stable 80 ms) -> 500 ms monotonic brake
         (or immediate cutoff if reversing / emergency SW1+SW2 / ADC fault / failsafe)
      -> PERMANENT LOCKOUT (motors=0, impeller=0, INH=0, LED0+LED1 pulse 50/950 ms)
*/

// Run state
bool isRunning = false;

// Timing (explicit 32-bit unsigned for identical wrap-around on AVR & 64-bit tests)
uint32_t previousLooptime_us = 0;
uint32_t startTime = 0;
uint32_t elapsedTime = 0;
uint32_t lastControlSampleUs = 0;
uint32_t controlDeltaUs = DERIVATIVE_REFERENCE_US;
uint32_t stopHighSince = 0;
bool stopHighPending = false;

// Control & geometry state
TrackState trackState;
int previousError = 0;
int filteredDeltaError = 0;
uint32_t failsafeStartTime = 0;
bool failsafeTimerActive = false;

// PWM
int velocityPWM = BASE_VELOCITY_PWM;
int velPWMDecrement = 0;
int outputPWML = 0;
int outputPWMR = 0;
int outputPWMImp = 0;

// Controlled stop brake phase
bool stopBrake_flag = false;
uint32_t stopBrakeStartTime = 0;
int stopInitialPWML = 0;
int stopInitialPWMR = 0;

// Compile-time fixed-point PD gains (0.001 precision, zero runtime float!)
static const int32_t KP_MILLI = (int32_t)(KP * 1000.0f + 0.5f);
static const int32_t KD_MILLI = (int32_t)(KD * 1000.0f + 0.5f);

void writeControlOutputs() {
  if (outputPWML > CONTROL_MAX_PWM_FORWARD) outputPWML = CONTROL_MAX_PWM_FORWARD;
  else if (outputPWML < CONTROL_MAX_PWM_BACKWARD) outputPWML = CONTROL_MAX_PWM_BACKWARD;

  if (outputPWMR > CONTROL_MAX_PWM_FORWARD) outputPWMR = CONTROL_MAX_PWM_FORWARD;
  else if (outputPWMR < CONTROL_MAX_PWM_BACKWARD) outputPWMR = CONTROL_MAX_PWM_BACKWARD;

  setPWM_MotorL(outputPWML);
  setPWM_MotorR(outputPWMR);
  setPWM_Impeller(outputPWMImp);
}

void runInit() {
  if (velocityPWM < MIN_VELOCITY_PWM) velocityPWM = MIN_VELOCITY_PWM;
  else if (velocityPWM > MAX_VELOCITY_PWM) velocityPWM = MAX_VELOCITY_PWM;

  enableMotorDrivers();
  setPWM_MotorL(0);
  setPWM_MotorR(0);

  trackStateReset(trackState);
  resetAmbientLightTracker();

  previousError = 0;
  filteredDeltaError = 0;
  failsafeTimerActive = false;

  outputPWML = 0;
  outputPWMR = 0;
  outputPWMImp = IMPELLER_PWM;
  velPWMDecrement = velocityPWM;

  stopBrake_flag = false;
  stopBrakeStartTime = 0;
  stopInitialPWML = 0;
  stopInitialPWMR = 0;
  stopHighPending = false;
  stopHighSince = 0;

  isRunning = true;

  elapsedTime = 0;
  startTime = millis();
  currentTime = startTime;
  failsafeStartTime = startTime;

  previousLooptime_us = micros();
  lastControlSampleUs = previousLooptime_us;
  controlDeltaUs = DERIVATIVE_REFERENCE_US;

  setPWM_Impeller(IMPELLER_PWM);
}

void updateVelocityLaunchRamp() {
  if (!stopBrake_flag && velPWMDecrement > 0) {
    if (elapsedTime >= RUN_VELOCITY_RAMP_TIME_MS) {
      velPWMDecrement = 0;
    } else {
      velPWMDecrement = velocityPWM -
                        (int)(((uint32_t)velocityPWM * elapsedTime) / RUN_VELOCITY_RAMP_TIME_MS);
    }
  }
}

void requestStop(bool immediate) {
  // Emergency, ADC fault, stall, failsafe, or STOP during reverse/pivot:
  // cut outputs immediately so the robot never lurches forward.
  if (immediate || outputPWML < 0 || outputPWMR < 0) {
    stopBrake_flag = true;
    isRunning = false;
    outputPWML = 0;
    outputPWMR = 0;
    outputPWMImp = 0;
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
  const uint32_t dt = currentTime - stopBrakeStartTime;
  if (!isRunning || dt >= STOP_BRAKE_TIME_MS) {
    requestStop(true);
    return;
  }
  const uint32_t remaining = STOP_BRAKE_TIME_MS - dt;
  outputPWML = (int)(((uint32_t)stopInitialPWML * remaining) / STOP_BRAKE_TIME_MS);
  outputPWMR = (int)(((uint32_t)stopInitialPWMR * remaining) / STOP_BRAKE_TIME_MS);
  outputPWMImp = IMPELLER_PWM;
  writeControlOutputs();
}

void computePivotRecoveryPWMs(int basePWM, bool pivotRight, bool brakeSpin, int &outL, int &outR) {
  int outer = basePWM;
  if (outer < TURN_RECOVERY_MIN_OUTER) outer = TURN_RECOVERY_MIN_OUTER;
  if (outer > TURN_RECOVERY_MAX_OUTER) outer = TURN_RECOVERY_MAX_OUTER;

  int inner = -((outer * 3) / 4);
  if (inner < CONTROL_MAX_PWM_BACKWARD) inner = CONTROL_MAX_PWM_BACKWARD;

  // On 1st reacquire candidate frame, cut pivot torque in half so the robot
  // decelerates its spin right into the incoming line (prevents whip overshoot).
  if (brakeSpin) {
    outer >>= 1;
    inner = 0;
  }

  if (pivotRight) {
    outL = outer;
    outR = inner;
  } else {
    outL = inner;
    outR = outer;
  }
}

void updatePeriod() {
  if (!isRunning) return;
  if (stopBrake_flag) {
    updateStopOutputs();
    return;
  }

  updateVelocityLaunchRamp();

  // Read & normalize 16 line sensors with adaptive ambient-light compensation
  readCalibratedSensors();
  if (sensorReadFault) {
    requestStop(true);
    return;
  }

  // Measure true control sample dt for accurate derivative scaling & stall protection
  const uint32_t sampleUs = micros();
  controlDeltaUs = sampleUs - lastControlSampleUs;
  lastControlSampleUs = sampleUs;
  if (controlDeltaUs == 0) controlDeltaUs = CONTROL_LOOP_PERIOD_US;
  if (controlDeltaUs >= CONTROL_STALL_STOP_US) {
    requestStop(true);
    return;
  }

  // Extract spatial sensor geometry and step pure logic state machine
  const SensorFrame frame = extractSensorFrame(sensorValues);
  const TrackDecision dec = trackLogicStep(trackState, frame);

  // Pure hardware safety failsafes (NEVER alter driving maneuvers; cut power only if
  // stuck off-track on endless white, runaway single-direction pivot, or dark floor/crossing):
  //   - MODE_DASH_STRAIGHT:  DASH_FAILSAFE_MS (500 ms -> prevents multi-meter off-table flight)
  //   - MODE_TURN_LEFT/RIGHT: PIVOT_FAILSAFE_MS (500 ms -> prevents multi-rev backward relock)
  //   - MODE_INTERSECTION / >=13 dark sensors: INTERSECTION_FAILSAFE_MS (450 ms -> dark floor guard)
  uint32_t activeFailsafeLimit = 0;
  if (dec.mode == MODE_INTERSECTION || frame.activeCount >= 13) {
    activeFailsafeLimit = INTERSECTION_FAILSAFE_MS;
  } else if (dec.mode == MODE_DASH_STRAIGHT) {
    activeFailsafeLimit = DASH_FAILSAFE_MS;
  } else if (dec.mode == MODE_TURN_LEFT || dec.mode == MODE_TURN_RIGHT) {
    activeFailsafeLimit = PIVOT_FAILSAFE_MS;
  } else if (frame.pattern == PAT_BLANK) {
    activeFailsafeLimit = LOST_LINE_FAILSAFE_MS;
  }

  if (activeFailsafeLimit > 0UL) {
    if (activeFailsafeLimit > LOST_LINE_FAILSAFE_MS) activeFailsafeLimit = LOST_LINE_FAILSAFE_MS;
    if (!failsafeTimerActive) {
      failsafeTimerActive = true;
      failsafeStartTime = currentTime;
    } else if ((uint32_t)(currentTime - failsafeStartTime) >= activeFailsafeLimit) {
      requestStop(true);
      return;
    }
  } else {
    failsafeTimerActive = false;
  }

  // Suction impeller stays continuously at full configured power throughout RUN
  outputPWMImp = IMPELLER_PWM;
  int base = velocityPWM - velPWMDecrement;
  if (base < 0) base = 0;

  if (dec.holdStraight) {
    // Dashed-line white gap OR perpendicular intersection: dead straight, zero swerve
    outputPWML = base;
    outputPWMR = base;
    previousError = 0;
    filteredDeltaError = 0;

  } else if (dec.pivotActive) {
    // Sharp corner white overshoot: immediate tight pivot in pre-loss exit direction
    computePivotRecoveryPWMs(base, dec.pivotRight, dec.brakeSpinCandidate, outputPWML, outputPWMR);
    previousError = dec.pivotRight ? (int)(LINE_CENTER_POSITION) : -(int)(LINE_CENTER_POSITION);
    filteredDeltaError = 0;

  } else {
    // Closed-loop integer PD line tracking (normal line, split continuity, or 90-deg carve)
    const int error = (int)dec.targetPosition - (int)LINE_CENTER_POSITION;
    int rawDelta = 0;
    if (dec.resetDerivative) {
      rawDelta = 0;
      filteredDeltaError = 0;
    } else {
      rawDelta = error - previousError;
      // Lightweight 1st-order EMA (alpha = 0.5) trims ADC quantization jitter in D-term
      filteredDeltaError = (filteredDeltaError + rawDelta) / 2;
    }
    previousError = error;

    const uint32_t dtUs = (controlDeltaUs < CONTROL_LOOP_PERIOD_US)
                              ? CONTROL_LOOP_PERIOD_US
                              : controlDeltaUs;
    const int32_t normalizedDelta =
        (dtUs == DERIVATIVE_REFERENCE_US)
            ? (int32_t)filteredDeltaError
            : (((int32_t)filteredDeltaError * (int32_t)DERIVATIVE_REFERENCE_US) / (int32_t)dtUs);

    int32_t steerPWM = ((int32_t)error * KP_MILLI + normalizedDelta * KD_MILLI) / 1000L;
    if (steerPWM > 1000L) steerPWM = 1000L;
    else if (steerPWM < -1000L) steerPWM = -1000L;

    mixDifferentialMotors(base, (int)steerPWM, outputPWML, outputPWMR);
  }

  writeControlOutputs();
}

void serviceRunControl() {
  if (!isRunning) return;

  currentTime = millis();

  // Emergency manual cutoff: SW1 + SW2 simultaneously
  if (readButton_1() && readButton_2()) {
    requestStop(true);
    return;
  }

  // MEBSTART STOP detection: D4 HIGH (5V) sustained for STOP_SIGNAL_CONFIRM_MS (80 ms)
  if (!stopBrake_flag) {
    if (readStartIdle()) {
      if (!stopHighPending) {
        stopHighPending = true;
        stopHighSince = currentTime;
      }
      if ((uint32_t)(currentTime - stopHighSince) >= STOP_SIGNAL_CONFIRM_MS) {
        requestStop(false);
      }
    } else {
      stopHighPending = false;
    }
  }

  if (!isRunning) return;

  const uint32_t nowUs = micros();
  const uint32_t dt = nowUs - previousLooptime_us;
  if (dt < CONTROL_LOOP_PERIOD_US) return;

  if (dt >= CONTROL_STALL_STOP_US) {
    requestStop(true);
    return;
  }

  previousLooptime_us = nowUs;
  elapsedTime = currentTime - startTime;
  updatePeriod();
}

// =====================================================================
//  MEBSTART Main State Machine (Exact Preserved Behavior)
// =====================================================================
void run() {
  bool started = false;

  while (!started) {
    // 1) WAIT_IDLE: require stable 5V HIGH idle signal before arming
    setLEDS(0);
    uint32_t highCount = 0;
    while (highCount < START_IDLE_CONFIRM_MS) {
      if (readStartIdle()) highCount++;
      else highCount = 0;
      delay(1);
    }

    // 2) ARMED: LED0 slow blink (ON immediately for clear visual cue), SW1/SW2 speed, await LOW START
    uint32_t lowSince = 0;
    bool lowPending = false;
    bool armedBlink = true;
    setLED_0(true);
    uint32_t lastBlink = millis();

    while (true) {
      if (startSignalLow()) {
        if (!lowPending) {
          lowPending = true;
          lowSince = millis();
        }
        if ((uint32_t)(millis() - lowSince) >= START_SIGNAL_CONFIRM_MS) break;
      } else {
        lowPending = false;
      }

      if ((uint32_t)(millis() - lastBlink) >= 500UL) {
        lastBlink = millis();
        armedBlink = !armedBlink;
        setLED_0(armedBlink);
      }

      if (readButton_1()) {
        if (velocityPWM >= MIN_VELOCITY_PWM + VELOCITY_PWM_STEP) {
          setLED_1(1);
          velocityPWM -= VELOCITY_PWM_STEP;
          while (readButton_1()) delay(10);
          delay(100);
          setLED_1(0);
        } else {
          // Visual limit cue (min speed reached)
          setLED_0(1);
          setLED_1(1);
          while (readButton_1()) delay(10);
          delay(100);
          setLED_1(0);
        }
        lowPending = false;
      } else if (readButton_2()) {
        if (velocityPWM <= MAX_VELOCITY_PWM - VELOCITY_PWM_STEP) {
          setLED_1(1);
          velocityPWM += VELOCITY_PWM_STEP;
          while (readButton_2()) delay(10);
          delay(100);
          setLED_1(0);
        } else {
          // Visual limit cue (max speed reached)
          setLED_0(1);
          setLED_1(1);
          while (readButton_2()) delay(10);
          delay(100);
          setLED_1(0);
        }
        lowPending = false;
      }
    }

    // 3) PREVACUUM: keep wheel drivers asleep (INH=0, matches ATLAS 1.4.3 base -> zero
    //    BTN9960LV wakeup surge/noise on 5V rail & hardware-guaranteed stationary wheels),
    //    while suction impeller ramps 0 -> IMPELLER_PWM over 1 s.
    setLEDS(0);  // clear ARMED LED0 state cleanly before LED2 pre-vacuum blink
    setPWM_MotorL(0);
    setPWM_MotorR(0);

    const uint32_t vacStart = millis();
    uint32_t highSince = 0;
    bool highPending = false;
    bool cancelled = false;
    int lastImpPwm = -1;
    bool lastLed2State = false;

    while (true) {
      if (readButton_1() && readButton_2()) {
        requestStop(true);
        disableRobot();
        return;
      }

      const uint32_t nowMs = millis();
      const uint32_t vacElapsed = nowMs - vacStart;
      const uint32_t clampedElapsed =
          (vacElapsed >= START_IMPELLER_RAMP_TIME_MS) ? START_IMPELLER_RAMP_TIME_MS : vacElapsed;
      const int impPwm =
          (int)(((uint32_t)IMPELLER_PWM * clampedElapsed) / START_IMPELLER_RAMP_TIME_MS);
      if (impPwm != lastImpPwm) {
        lastImpPwm = impPwm;
        setPWM_Impeller(impPwm);
      }

      const bool led2State = ((vacElapsed / 100UL) % 2UL) != 0;
      if (led2State != lastLed2State) {
        lastLed2State = led2State;
        setLED_2(led2State);
      }

      if (readStartIdle()) {
        if (!highPending) {
          highPending = true;
          highSince = nowMs;
        }
        if ((uint32_t)(nowMs - highSince) >= STOP_SIGNAL_CONFIRM_MS) {
          cancelled = true;
          break;
        }
      } else {
        highPending = false;
        if (vacElapsed >= START_IMPELLER_RAMP_TIME_MS) {
          break;
        }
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

    if (readButton_1() && readButton_2()) {
      requestStop(true);
      disableRobot();
      return;
    }

    setPWM_Impeller(IMPELLER_PWM);
    started = true;
  }

  // 4) RUN: all LEDs ON, deterministic 750 us control loop
  setLEDS(1);
  runInit();

  while (isRunning) {
    serviceRunControl();
  }

  // 5) PERMANENT LOCKOUT (requires RESET / power cycle)
  disableRobot();
}

void disableRobot() {
  setPWM_MotorL(0);
  setPWM_MotorR(0);
  setPWM_Impeller(0);
  disableMotorDrivers();

  delay(500);

  // Permanent standby lockout: LED0 + LED1 brief pulse every second
  while (true) {
    setLED_0(1);
    setLED_1(1);
    delay(50);
    setLED_0(0);
    setLED_1(0);
    delay(950);
  }
}
