/*
  RunControl.ino - MEBSTART Instant Drag-Launch + 8m Sprint + 4-Stage Safe Active Brake
  Turquoise-Velox IZTECH

  MEBSTART / Kumanda Behavior (optimized for simultaneous 2-robot drag launch):
    WAIT_IDLE (5V stable 50 ms) -> ARMED (LED0 blink, SW1/SW2 speed)
    -> Kumanda 1st press (0V stable 30 ms)
    -> IMMEDIATE RUN (ZERO 1s standstill pre-vacuum! All LEDs ON; wheels ramp 250 ms
       and suction turbine ramps 180 ms in parallel for instant drag-race reaction)
    -> AUTONOMOUS FINISH BRAKE (when all 16 sensors read white for 6 frames after 900 ms):
         [Stage 0] FINISH_CLEAR_DELAY_MS (15 ms): rear clears finish line, turbine boosts to 215
         [Stage 1] BRAKE_PRE_SHORT_MS (30 ms):    short-brake buffer (INH=1, 0 PWM) + 215 vacuum
         [Stage 2] BRAKE_REVERSE_TIME_MS (150 ms): soft ramp-in (20 ms) + tapered reverse + 215 vacuum
         [Stage 3] BRAKE_HOLD_TIME_MS (350 ms):   coil short-brake (INH=1, 0 PWM) + 215 vacuum clamp
         [Stage 4] PERMANENT LOCKOUT (motors=0, turbine=0, INH=0)
    -> Referee Kumanda STOP (5V stable 80 ms, active in ALL phases including braking)
       or SW1+SW2 emergency -> safe stop & permanent lockout.
*/

enum SprintPhase : byte {
  PHASE_SPRINT = 0,           // 8m straight-line sprint tracking
  PHASE_FINISH_CLEAR = 1,     // Stage 0: brief straight coast so 24.5cm rear clears finish line
  PHASE_FINISH_SHORT_PRE = 2, // Stage 1: electromagnetic short-brake buffer before reverse torque
  PHASE_FINISH_REV = 3,       // Stage 2: soft ramp-in + tapered reverse active braking + max vacuum
  PHASE_FINISH_HOLD = 4,      // Stage 3: electromagnetic short-brake + max vacuum clamp
  PHASE_REMOTE_STOP = 5       // Controlled ramp-down on referee STOP during sprint
};

// Run state
bool isRunning = false;
SprintPhase sprintPhase = PHASE_SPRINT;

// Timing
unsigned long previousLooptime_us = 0;
unsigned long startTime = 0;
unsigned long elapsedTime = 0;
unsigned long lastControlSampleUs = 0;
unsigned long controlDeltaUs = DERIVATIVE_REFERENCE_US;
unsigned long phaseStartTime = 0;
unsigned long stopHighSince = 0;
bool stopHighPending = false;

// Sprint tracking & finish detection state
int previousError = 0;
int filteredDeltaError = 0;
bool hasSeenLine = false;
bool resetDerivativeNext = true;
byte allWhiteConfirmCount = 0;
int brakeReversePeakPWM = 0;

// PWM
int velocityPWM = BASE_VELOCITY_PWM;
int velPWMDecrement = 0;
int impPWMDecrement = 0;
int outputPWML = 0;
int outputPWMR = 0;
int outputPWMImp = 0;

// Remote stop brake initial PWM snapshot
int stopInitialPWML = 0;
int stopInitialPWMR = 0;

// Compile-time fixed-point PD gains (zero runtime float!)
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

  resetAmbientLightTracker();

  sprintPhase = PHASE_SPRINT;
  previousError = 0;
  filteredDeltaError = 0;
  hasSeenLine = false;
  resetDerivativeNext = true;
  allWhiteConfirmCount = 0;
  brakeReversePeakPWM = 0;

  outputPWML = 0;
  outputPWMR = 0;
  outputPWMImp = 0;
  velPWMDecrement = velocityPWM;
  impPWMDecrement = IMPELLER_RUN_PWM;

  stopInitialPWML = 0;
  stopInitialPWMR = 0;
  stopHighPending = false;
  stopHighSince = 0;

  isRunning = true;

  elapsedTime = 0;
  startTime = millis();
  currentTime = startTime;
  phaseStartTime = startTime;

  previousLooptime_us = micros();
  lastControlSampleUs = previousLooptime_us;
  controlDeltaUs = DERIVATIVE_REFERENCE_US;

  setPWM_Impeller(0);
}

void updateVelocityLaunchRamp() {
  if (sprintPhase == PHASE_SPRINT && velPWMDecrement > 0) {
    if (elapsedTime >= RUN_VELOCITY_RAMP_TIME_MS) {
      velPWMDecrement = 0;
    } else {
      velPWMDecrement = velocityPWM -
                        (int)(((uint32_t)velocityPWM * elapsedTime) / RUN_VELOCITY_RAMP_TIME_MS);
    }
  }

  if (sprintPhase == PHASE_SPRINT && impPWMDecrement > 0) {
    if (elapsedTime >= RUN_IMPELLER_RAMP_TIME_MS) {
      impPWMDecrement = 0;
    } else {
      impPWMDecrement = IMPELLER_RUN_PWM -
                        (int)(((uint32_t)IMPELLER_RUN_PWM * elapsedTime) / RUN_IMPELLER_RAMP_TIME_MS);
    }
  }
}

void requestStop(bool immediate) {
  if (immediate || outputPWML < 0 || outputPWMR < 0 || sprintPhase != PHASE_SPRINT) {
    isRunning = false;
    outputPWML = 0;
    outputPWMR = 0;
    outputPWMImp = 0;
    writeControlOutputs();
    disableMotorDrivers();
    setLEDS(0);
    return;
  }

  sprintPhase = PHASE_REMOTE_STOP;
  phaseStartTime = currentTime;
  stopInitialPWML = outputPWML;
  stopInitialPWMR = outputPWMR;
  setLEDS(0);
}

void enterAutonomousFinishBrake() {
  // Compute speed-scaled reverse braking magnitude so low-speed tests don't jump backward
  // while 180..210 PWM 3S sprints get maximum stopping bite.
  int32_t scaled = ((int32_t)BRAKE_REVERSE_PWM * (int32_t)velocityPWM) / (int32_t)BRAKE_REF_VELOCITY_PWM;
  if (scaled < 40L) scaled = 40L;
  if (scaled > -CONTROL_MAX_PWM_BACKWARD) scaled = -CONTROL_MAX_PWM_BACKWARD;
  brakeReversePeakPWM = (int)scaled;

  // Boost suction turbine immediately to maximum vacuum downforce!
  outputPWMImp = IMPELLER_BRAKE_PWM;
  setPWM_Impeller(outputPWMImp);

  // Visual cue: LED2 ON during active braking
  setLED_0(0);
  setLED_1(0);
  setLED_2(1);

  phaseStartTime = currentTime;
  if (FINISH_CLEAR_DELAY_MS > 0UL) {
    sprintPhase = PHASE_FINISH_CLEAR;
  } else if (BRAKE_PRE_SHORT_MS > 0UL) {
    sprintPhase = PHASE_FINISH_SHORT_PRE;
  } else if (BRAKE_REVERSE_TIME_MS > 0UL) {
    sprintPhase = PHASE_FINISH_REV;
  } else {
    sprintPhase = PHASE_FINISH_HOLD;
  }
}

void updateFinishBrakeSequence() {
  const unsigned long phaseDt = currentTime - phaseStartTime;

  if (sprintPhase == PHASE_FINISH_CLEAR) {
    // Stage 0: Brief straight coast so the 24.5 cm rear bumper completely clears the finish line
    // while the suction turbine is already spooling up to 215 PWM max downforce!
    if (phaseDt >= FINISH_CLEAR_DELAY_MS) {
      phaseStartTime = currentTime;
      if (BRAKE_PRE_SHORT_MS > 0UL) sprintPhase = PHASE_FINISH_SHORT_PRE;
      else if (BRAKE_REVERSE_TIME_MS > 0UL) sprintPhase = PHASE_FINISH_REV;
      else sprintPhase = PHASE_FINISH_HOLD;
    } else {
      int coastPWM = velocityPWM - velPWMDecrement;
      if (coastPWM < 0) coastPWM = 0;
      outputPWML = coastPWM;
      outputPWMR = coastPWM;
      outputPWMImp = IMPELLER_BRAKE_PWM;
      writeControlOutputs();
      return;
    }
  }

  if (sprintPhase == PHASE_FINISH_SHORT_PRE) {
    // Stage 1: Electromagnetic short-brake buffer (INH=1, 0 PWM) + 215 PWM max vacuum!
    // Bleeds off peak speed & back-EMF cleanly before reverse torque arrives (protects
    // 7.4V Coreless 1023 brushes, pinions, and 3S power rail from plug-braking spikes).
    const unsigned long preDt = currentTime - phaseStartTime;
    if (preDt >= BRAKE_PRE_SHORT_MS) {
      phaseStartTime = currentTime;
      sprintPhase = (BRAKE_REVERSE_TIME_MS > 0UL) ? PHASE_FINISH_REV : PHASE_FINISH_HOLD;
    } else {
      outputPWML = 0;
      outputPWMR = 0;
      outputPWMImp = IMPELLER_BRAKE_PWM;
      engageShortBrake();
      setPWM_Impeller(outputPWMImp);
      return;
    }
  }

  if (sprintPhase == PHASE_FINISH_REV) {
    // Stage 2: Soft ramp-in (0 -> -peak) then tapered reverse pulse (-peak -> 0) + max vacuum!
    // Equal L & R PWM keeps the robot arrow-straight inside its lane without harsh wheel lockup.
    const unsigned long revDt = currentTime - phaseStartTime;
    if (revDt >= BRAKE_REVERSE_TIME_MS) {
      phaseStartTime = currentTime;
      sprintPhase = PHASE_FINISH_HOLD;
    } else {
      int revMag = 0;
      if (BRAKE_REVERSE_RAMP_IN_MS > 0UL && revDt < BRAKE_REVERSE_RAMP_IN_MS) {
        revMag = (int)(((uint32_t)brakeReversePeakPWM * (revDt + 1UL)) / BRAKE_REVERSE_RAMP_IN_MS);
      } else {
        const unsigned long taperSpan =
            (BRAKE_REVERSE_TIME_MS > BRAKE_REVERSE_RAMP_IN_MS)
                ? (BRAKE_REVERSE_TIME_MS - BRAKE_REVERSE_RAMP_IN_MS)
                : BRAKE_REVERSE_TIME_MS;
        const unsigned long remain = BRAKE_REVERSE_TIME_MS - revDt;
        revMag = (int)(((uint32_t)brakeReversePeakPWM * remain) / taperSpan);
      }
      if (revMag > brakeReversePeakPWM) revMag = brakeReversePeakPWM;
      const int revCmd = -revMag;
      outputPWML = revCmd;
      outputPWMR = revCmd;
      outputPWMImp = IMPELLER_BRAKE_PWM;
      writeControlOutputs();
      return;
    }
  }

  if (sprintPhase == PHASE_FINISH_HOLD) {
    // Stage 3: Electromagnetic coil short-brake (INH=1, L=0, R=0) + max vacuum clamp!
    // Kills final inertia completely with ZERO risk of rolling backward over the finish line.
    const unsigned long holdDt = currentTime - phaseStartTime;
    if (holdDt >= BRAKE_HOLD_TIME_MS) {
      // Stage 4: Robot is dead stopped inside 1m zone -> cut power & permanent lockout!
      requestStop(true);
      return;
    }
    outputPWML = 0;
    outputPWMR = 0;
    outputPWMImp = IMPELLER_BRAKE_PWM;
    engageShortBrake();
    setPWM_Impeller(outputPWMImp);
    return;
  }
}

void updateRemoteStopOutputs() {
  const unsigned long dt = currentTime - phaseStartTime;
  if (!isRunning || dt >= STOP_BRAKE_TIME_MS) {
    requestStop(true);
    return;
  }
  const unsigned long remain = STOP_BRAKE_TIME_MS - dt;
  outputPWML = (int)(((uint32_t)stopInitialPWML * remain) / STOP_BRAKE_TIME_MS);
  outputPWMR = (int)(((uint32_t)stopInitialPWMR * remain) / STOP_BRAKE_TIME_MS);
  outputPWMImp = IMPELLER_BRAKE_PWM;
  writeControlOutputs();
}

void updatePeriod() {
  if (!isRunning) return;

  // Hard thermal/runaway safety limit for 3S protection
  if (elapsedTime >= MAX_RUN_SAFETY_MS) {
    requestStop(true);
    return;
  }

  if (sprintPhase == PHASE_REMOTE_STOP) {
    updateRemoteStopOutputs();
    return;
  }

  if (sprintPhase == PHASE_FINISH_CLEAR ||
      sprintPhase == PHASE_FINISH_SHORT_PRE ||
      sprintPhase == PHASE_FINISH_REV ||
      sprintPhase == PHASE_FINISH_HOLD) {
    updateFinishBrakeSequence();
    return;
  }

  // ==================== PHASE_SPRINT (8m Straight Drag) ====================
  updateVelocityLaunchRamp();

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

  int base = velocityPWM - velPWMDecrement;
  if (base < 0) base = 0;
  int impCmd = IMPELLER_RUN_PWM - impPWMDecrement;
  if (impCmd < 0) impCmd = 0;
  outputPWMImp = impCmd;

  // 1) ALL 16 SENSORS WHITE -> Finish zone detection!
  if (activeSensorsCount == 0) {
    if (hasSeenLine && elapsedTime >= FINISH_ARM_MIN_RUN_MS) {
      if (allWhiteConfirmCount < 255) allWhiteConfirmCount++;
      if (allWhiteConfirmCount >= FINISH_WHITE_CONFIRM_FRAMES) {
        enterAutonomousFinishBrake();
        updateFinishBrakeSequence();
        return;
      }
    }
    // Hold dead straight during the 3 ms confirmation window (or if launched slightly off-line)
    outputPWML = base;
    outputPWMR = base;
    previousError = 0;
    filteredDeltaError = 0;
    resetDerivativeNext = true;
    writeControlOutputs();
    return;
  }

  // Black line detected -> reset all-white finish counter
  allWhiteConfirmCount = 0;
  hasSeenLine = true;

  // 2) PERPENDICULAR START / FINISH BAR (wide black bar >= 8 sensors):
  //    Drive arrow-straight across the horizontal bar with zero steering twitch!
  if (activeSensorsCount >= WIDE_BAR_MIN_SENSORS) {
    outputPWML = base;
    outputPWMR = base;
    previousError = 0;
    filteredDeltaError = 0;
    resetDerivativeNext = true;
    writeControlOutputs();
    return;
  }

  // 3) LASER-STRAIGHT HIGH-SPEED INTEGER PD TRACKING (continuous error -> zero deadband D-jitter)
  const int error = (int)position - (int)LINE_CENTER_POSITION;

  int rawDelta = 0;
  if (resetDerivativeNext) {
    rawDelta = 0;
    filteredDeltaError = 0;
    resetDerivativeNext = false;
  } else {
    rawDelta = error - previousError;
    filteredDeltaError = (filteredDeltaError + rawDelta) / 2;
  }
  previousError = error;

  const unsigned long dtUs = (controlDeltaUs < CONTROL_LOOP_PERIOD_US)
                                 ? CONTROL_LOOP_PERIOD_US
                                 : controlDeltaUs;
  const int32_t normalizedDelta =
      (dtUs == DERIVATIVE_REFERENCE_US)
          ? (int32_t)filteredDeltaError
          : (((int32_t)filteredDeltaError * (int32_t)DERIVATIVE_REFERENCE_US) / (int32_t)dtUs);

  int32_t steerPWM = ((int32_t)error * KP_MILLI + normalizedDelta * KD_MILLI) / 1000L;
  if (steerPWM > SPRINT_MAX_STEER_PWM) steerPWM = SPRINT_MAX_STEER_PWM;
  else if (steerPWM < -SPRINT_MAX_STEER_PWM) steerPWM = -SPRINT_MAX_STEER_PWM;

  mixDifferentialMotors(base, (int)steerPWM, outputPWML, outputPWMR);
  writeControlOutputs();
}

void serviceRunControl() {
  if (!isRunning) return;

  currentTime = millis();

  // Emergency manual stop: SW1 + SW2 simultaneously
  if (readButton_1() && readButton_2()) {
    requestStop(true);
    return;
  }

  // MEBSTART STOP: D4 HIGH (5V) sustained for STOP_SIGNAL_CONFIRM_MS (80 ms)
  // Active across ALL phases (including autonomous finish braking!) for full safety compliance.
  if (sprintPhase != PHASE_REMOTE_STOP) {
    if (readStartIdle()) {
      if (!stopHighPending) {
        stopHighPending = true;
        stopHighSince = currentTime;
      }
      if ((unsigned long)(currentTime - stopHighSince) >= STOP_SIGNAL_CONFIRM_MS) {
        requestStop(sprintPhase != PHASE_SPRINT);
      }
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

  previousLooptime_us = nowUs;
  elapsedTime = currentTime - startTime;
  updatePeriod();
}

// =====================================================================
//  MEBSTART Main State Machine (Instant Drag-Race Launch, Zero 1s Wait!)
// =====================================================================
void run() {
  // 1) WAIT_IDLE: require stable 5V HIGH before arming (blocks stuck-LOW power-on)
  setLEDS(0);
  unsigned long highCount = 0;
  while (highCount < START_IDLE_CONFIRM_MS) {
    if (readStartIdle()) highCount++;
    else highCount = 0;
    delay(1);
  }

  // 2) ARMED: LED0 slow blink, SW1 (-10) / SW2 (+10) speed selection, await LOW START
  unsigned long lowSince = 0;
  bool lowPending = false;
  bool armedBlink = false;
  unsigned long lastBlink = millis();

  while (true) {
    if (startSignalLow()) {
      if (!lowPending) {
        lowPending = true;
        lowSince = millis();
      }
      if ((unsigned long)(millis() - lowSince) >= START_SIGNAL_CONFIRM_MS) break;
    } else {
      lowPending = false;
    }

    if ((unsigned long)(millis() - lastBlink) >= 500UL) {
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
        setLED_0(1);
        setLED_1(1);
        while (readButton_2()) delay(10);
        delay(100);
        setLED_1(0);
      }
      lowPending = false;
    }
  }

  // 3) IMMEDIATE RUN: 8m sprint + parallel wheel/turbine launch ramp (ZERO 1s standstill!)
  setLEDS(1);
  runInit();

  while (isRunning) {
    serviceRunControl();
  }

  // 4) PERMANENT LOCKOUT (robot sits completely motionless in 1m finish box)
  disableRobot();
}

void disableRobot() {
  setPWM_MotorL(0);
  setPWM_MotorR(0);
  setPWM_Impeller(0);
  disableMotorDrivers();

  delay(500);

  while (true) {
    setLED_0(1);
    setLED_1(1);
    delay(50);
    setLED_0(0);
    setLED_1(0);
    delay(950);
  }
}
