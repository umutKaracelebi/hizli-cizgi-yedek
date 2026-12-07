#include "firmware_harness.h"
#include <cmath>
#include <cstdio>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static int g_pass = 0;
static int g_fail = 0;

#define CHECK(cond, msg)                                     \
  do {                                                       \
    if (cond) {                                              \
      ++g_pass;                                              \
    } else {                                                 \
      ++g_fail;                                              \
      printf("FAIL [%s:%d]: %s\n", __FILE__, __LINE__, msg); \
    }                                                        \
  } while (0)

static void setupCal() {
  TestBoard::reset();
  UIInit();
  sensorsInit();
  motorsInit();
  invertSensorReads = true;  // SW2 black line on white vinyl
  resetCalibrationValues();
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    minSensorValues[i] = 11;
    maxSensorValues[i] = 211;
  }
  computeSensorCalibrationTables();
}

static void setPat(const char *pat, uint8_t bg = 11, uint8_t ln = 211) {
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    const uint8_t o = (pat[i] == '#') ? ln : bg;
    TestBoard::adcRaw[i] = (uint8_t)(255 - o);
  }
}

static void stepOnce() {
  TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
  currentTime = millis();
  elapsedTime = currentTime - startTime;
  updatePeriod();
}

// ============================================================================
// TEST 1: 8-METER STRAIGHT SPRINT + 1-METER BRAKE ZONE PHYSICS (3S & 2S!)
// ============================================================================
// Models ATLAS 1.4.3 (length 245 mm, sensor bar 220 mm ahead of rear bumper,
// wheelbase 115 mm, sensor bar 105 mm ahead of axle):
//   - x = 0..8000 mm: 20 mm black straight line on white vinyl
//   - x = 0 mm: perpendicular Start Line bar (20 mm wide)
//   - x = 8000 mm: perpendicular Finish Line bar (20 mm wide)
//   - x = 8000..9000 mm: ALL-WHITE 1.00 m brake box!
//   - Realistic 3S motor physics + vacuum-assisted braking drag + vinyl glare!
struct DragResult {
  bool stoppedAutonomously;
  double sprintTimeSec;
  double totalTimeSec;
  double finalNoseMm;      // front of robot (must be < 9000 mm)
  double finalRearMm;      // rear bumper (must be > 8000 mm!)
  double maxSprintLatMm;   // max lateral offset during 8m sprint (< 25 mm!)
  double finalBrakeLatMm;  // lateral position inside 1m brake box (< 150 mm = well inside 500mm lane!)
  bool reversedOverFinish;
};

static DragResult runIztechDragSim(int pwm, double vmaxAt250MmS, bool vinylGlare, bool motorSkew,
                                   bool shadowedBrakeZone = false) {
  setupCal();
  velocityPWM = pwm;
  runInit();

  const double wheelbase = 115.0;
  const double sensorFwdFromAxle = 105.0;
  const double noseFromAxle = 120.0;      // front tip of sensor bar PCB
  const double rearFromAxle = 125.0;      // rear bumper (total length = 245 mm!)
  const double sensorPitch = 8.0;
  const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;

  // Start slightly crooked (+10 mm lateral offset, +3 deg yaw) behind start bar!
  double x = -150.0, y = 10.0, th = 3.0 * M_PI / 180.0;
  double vL = 0.0, vR = 0.0;
  double maxLat = 0.0;
  double sprintT = 0.0;
  bool crossedFinish = false;
  bool revPastFinish = false;

  DragResult r = {false, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, false};

  for (int step = 0; step < (int)(7.0 / dt); step++) {
    const double tSec = step * dt;
    const double cx = x + sensorFwdFromAxle * cos(th);
    const double cy = y + sensorFwdFromAxle * sin(th);
    const double rx = sin(th);
    const double ry = -cos(th);

    if (!crossedFinish && fabs(y) > maxLat) maxLat = fabs(y);

    // Simulate glossy overhead spotlight glare at 3.5m..4.5m (55% contrast drop!)
    uint8_t bgO = 11, lineO = 211;
    if (vinylGlare && cx >= 3500.0 && cx <= 4500.0) {
      bgO = 12;
      lineO = 100;  // severe glare on black line!
    }

    for (int i = 0; i < TOTAL_SENSORS; i++) {
      const double lat = ((double)i - 7.5) * sensorPitch;
      const double sx = cx + lat * rx;
      const double sy = cy + lat * ry;

      // Track geometry:
      // 1) Start bar at x=0 (width 20mm)
      // 2) Finish bar at x=8000 (width 20mm)
      // 3) Straight sprint line y=0 for x in [-250..8000] (width 20mm)
      double d = 1e9;
      if (sx >= -250.0 && sx <= 8010.0) {
        d = fabs(sy);
      }
      const double dStartBar = fabs(sx - 0.0);
      if (dStartBar < d) d = dStartBar;
      const double dFinBar = fabs(sx - 8000.0);
      if (dFinBar < d) d = dFinBar;

      const double edge = d - 10.0;
      double cov = (edge <= -3.5) ? 1.0 : (edge >= 3.5 ? 0.0 : 0.5 - edge / 7.0);
      // Optional harsh +65 shadow half-bar inside the 1m white brake zone (x > 8015)
      uint8_t localBg = bgO;
      if (shadowedBrakeZone && sx > 8015.0 && i < 8) {
        localBg = 76;  // norm ~82 on half the bar -> MUST NOT mask white brake zone!
      }
      const uint8_t oriented = (uint8_t)(localBg + cov * (double)(lineO - localBg));
      TestBoard::adcRaw[i] = (uint8_t)(255 - oriented);
    }

    TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
    currentTime = millis();
    elapsedTime = currentTime - startTime;
    updatePeriod();

    const double noseX = x + noseFromAxle * cos(th);
    const double rearX = x - rearFromAxle * cos(th);
    if (!crossedFinish && noseX >= 8000.0) {
      crossedFinish = true;
      sprintT = tSec;
    }

    // Physical wheel dynamics with tire friction limit + vacuum downforce braking:
    // On 3S/2S vinyl with suction fan:
    //   - Driving: first-order motor lag tau = 28 ms
    //   - Active reverse thrust + 215 PWM vacuum: strong decel capped by tire grip (~14 m/s^2)
    //   - Electromagnetic coil short-brake (INH=1, 0 PWM) + 215 PWM vacuum: ~7.5 m/s^2 drag to 0!
    //   - Free coast (INH=0): rolling resistance ~2.0 m/s^2
    const double gainL = motorSkew ? 0.96 : 1.00;
    const double vacFactor = (double)OCR2A / 200.0;  // vacuum boosts normal force!
    const double maxGripDecel = (6500.0 + 7500.0 * vacFactor);  // mm/s^2 (~14.5 m/s^2 @ 215 PWM)

    auto stepWheel = [&](double &vw, int cmdPWM, double gain) {
      if (!TestBoard::motorDriverEnabled) {
        // Free coast drag
        const double dec = 2000.0 * dt;
        if (fabs(vw) <= dec) vw = 0.0;
        else vw -= (vw > 0 ? dec : -dec);
        return;
      }
      if (cmdPWM == 0) {
        // Electromagnetic short-brake (INH=1, PWM=0): opposes velocity, NEVER reverses!
        const double drag = (3500.0 + 4000.0 * vacFactor) * dt;
        if (fabs(vw) <= drag) vw = 0.0;
        else vw -= (vw > 0 ? drag : -drag);
        return;
      }
      const double targetV = ((double)cmdPWM / 250.0) * vmaxAt250MmS * gain;
      double dv = (targetV - vw) * (dt / (0.028 + dt));
      const double maxDv = maxGripDecel * dt;
      if (dv > maxDv) dv = maxDv;
      else if (dv < -maxDv) dv = -maxDv;
      vw += dv;
    };

    stepWheel(vL, outputPWML, gainL);
    stepWheel(vR, outputPWMR, 1.00);

    const double v = 0.5 * (vL + vR);
    const double omega = (vR - vL) / wheelbase;
    x += v * cos(th) * dt;
    y += v * sin(th) * dt;
    th += omega * dt;

    if (crossedFinish && v < -150.0 && rearX < 8000.0) {
      revPastFinish = true;
    }

    if (!isRunning) {
      // Simulate any tiny residual coast after drivers shut down (verify robot is already stopped!)
      for (int c = 0; c < 400 && (fabs(vL) > 1.0 || fabs(vR) > 1.0); c++) {
        stepWheel(vL, 0, 1.0);
        stepWheel(vR, 0, 1.0);
        x += 0.5 * (vL + vR) * cos(th) * dt;
        y += 0.5 * (vL + vR) * sin(th) * dt;
      }
      r.stoppedAutonomously = true;
      r.sprintTimeSec = sprintT;
      r.totalTimeSec = tSec;
      r.finalNoseMm = x + noseFromAxle * cos(th);
      r.finalRearMm = x - rearFromAxle * cos(th);
      r.maxSprintLatMm = maxLat;
      r.finalBrakeLatMm = fabs(y);
      r.reversedOverFinish = revPastFinish;
      break;
    }
  }
  return r;
}

static void testDragRacePhysics() {
  printf("--- Suite 1: IZTECH 8m Sprint + 1m Active Brake Physics ---\n");
  // 3S model: ~4.9 m/s @ 250 PWM -> ~4.1 m/s @ 210 PWM, ~3.5 m/s @ 180 PWM, ~2.9 m/s @ 150 PWM
  const int speeds3S[] = {150, 180, 200, 210};
  for (int i = 0; i < 4; i++) {
    DragResult r = runIztechDragSim(speeds3S[i], 4900.0, true, true);
    printf("  [3S PWM=%3d + glare + 4%% skew] sprint=%.2fs  rear=+%.1fcm  nose=+%.1fcm  sprintLat=%.1fmm  brakeLat=%.1fmm\n",
           speeds3S[i], r.sprintTimeSec,
           (r.finalRearMm - 8000.0) / 10.0,
           (r.finalNoseMm - 8000.0) / 10.0,
           r.maxSprintLatMm, r.finalBrakeLatMm);
    CHECK(r.stoppedAutonomously, "3S sprint stopped autonomously inside brake box");
    CHECK(r.finalRearMm > 8000.0, "3S rear bumper completely cleared 8.00m finish line (>0 cm)");
    CHECK(r.finalNoseMm < 9000.0, "3S front nose stopped cleanly before 9.00m far wall (<100 cm)");
    CHECK(!r.reversedOverFinish, "3S braking did not reverse back over finish line");
    CHECK(r.maxSprintLatMm < 25.0, "3S 8m sprint tracked arrow-straight (<25 mm max lateral error)");
    CHECK(r.finalBrakeLatMm < 150.0, "3S stopped cleanly inside its 500 mm lane (<150 mm lateral drift)");
  }

  // 2S model (~3.1 m/s @ 250 PWM) at 210 PWM (also works cleanly on 2S!)
  {
    DragResult r2 = runIztechDragSim(210, 3100.0, true, false, false);
    printf("  [2S PWM=210 + glare]           sprint=%.2fs  rear=+%.1fcm  nose=+%.1fcm  sprintLat=%.1fmm  brakeLat=%.1fmm\n",
           r2.sprintTimeSec,
           (r2.finalRearMm - 8000.0) / 10.0,
           (r2.finalNoseMm - 8000.0) / 10.0,
           r2.maxSprintLatMm, r2.finalBrakeLatMm);
    CHECK(r2.stoppedAutonomously && r2.finalRearMm > 8000.0 && r2.finalNoseMm < 9000.0 && r2.maxSprintLatMm < 25.0,
          "2S @ 210 PWM also clears finish line with rear and stops inside 1m zone");
  }

  // Adversarial 3S @ 210 PWM + harsh +65 half-bar shadow INSIDE the 1m white brake box!
  {
    DragResult rSh = runIztechDragSim(210, 4900.0, true, true, true);
    printf("  [3S PWM=210 + SHADOW BRAKEBOX] sprint=%.2fs  rear=+%.1fcm  nose=+%.1fcm  sprintLat=%.1fmm  brakeLat=%.1fmm\n",
           rSh.sprintTimeSec,
           (rSh.finalRearMm - 8000.0) / 10.0,
           (rSh.finalNoseMm - 8000.0) / 10.0,
           rSh.maxSprintLatMm, rSh.finalBrakeLatMm);
    CHECK(rSh.stoppedAutonomously && rSh.finalRearMm > 8000.0 && rSh.finalNoseMm < 9000.0 && rSh.finalBrakeLatMm < 150.0,
          "3S @ 210 PWM STILL triggers finish braking cleanly even under +65 half-bar shadow in 1m brake box");
  }
}

static void testFinishTriggerAndStages() {
  printf("--- Suite 2: Finish Detection, 4-Stage Safe Brake & Shadow/Glare Rejection ---\n");
  setupCal();
  velocityPWM = 210;
  runInit();

  // Verify parallel launch ramp: at ~90 ms impeller is ramping up (0 < imp < IMPELLER_RUN_PWM)
  setPat(".......##.......");
  for (int k = 0; k < 120; k++) stepOnce();
  CHECK(outputPWMImp > 0 && outputPWMImp < IMPELLER_RUN_PWM,
        "Parallel launch ramp spins turbine smoothly alongside wheels from t=0");

  // Early vinyl white bounce BEFORE FINISH_ARM_MIN_RUN_MS (900 ms): even 10 frames MUST NOT trigger finish brake!
  setPat("................");
  for (int k = 0; k < 10; k++) stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == outputPWMR,
        "10-frame white vinyl bounce before FINISH_ARM_MIN_RUN_MS (900 ms) ignored safely");
  setPat(".......##.......");
  // Warm up past FINISH_ARM_MIN_RUN_MS (900 ms -> ~1250 steps) on centered line
  for (int k = 0; k < 1200; k++) stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWMImp == IMPELLER_RUN_PWM,
        "In sprint phase past 900 ms with full run impeller PWM");

  // 4-frame white bounce mid-sprint (< FINISH_WHITE_CONFIRM_FRAMES = 6) -> MUST NOT trigger finish brake!
  setPat("................");
  for (int k = 0; k < 4; k++) stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == outputPWMR,
        "4-frame white glitch ignored (< 6 frames), stays straight");
  // Line return resets white confirm counter & suppresses derivative kick after brief white bounce!
  setPat("..........##....");  // off-center return (+3000 error)
  stepOnce();
  CHECK(allWhiteConfirmCount == 0 && sprintPhase == PHASE_SPRINT && filteredDeltaError == 0,
        "Line return after brief white bounce suppresses derivative kick (filteredDeltaError==0)");
  setPat(".......##.......");
  stepOnce();
  CHECK(filteredDeltaError != 0, "Subsequent frame after reacquire resumes normal D-term tracking");

  // Also verify off-center launch (frame 1 after runInit) has zero derivative kick!
  {
    setupCal();
    velocityPWM = 210;
    runInit();
    setPat("......##........");  // off-center at launch
    stepOnce();
    CHECK(filteredDeltaError == 0, "Off-center launch frame 1 has zero derivative kick");
  }

  // Verify +65 half-bar shadow on pure white floor reads activeSensorsCount == 0 (no phantom line!)
  {
    setupCal();
    for (int i = 0; i < TOTAL_SENSORS; i++) {
      const uint8_t o = (i < 8) ? 76 : 11;
      TestBoard::adcRaw[i] = (uint8_t)(255 - o);
    }
    readCalibratedSensors();
    CHECK(activeSensorsCount == 0, "IZTECH: +65 shadow half-bar on white brake zone produces 0 active sensors");
  }

  setupCal();
  velocityPWM = 210;
  runInit();
  setPat(".......##.......");
  for (int k = 0; k < 1250; k++) stepOnce();

  // Perpendicular finish bar (all 16 black) + tilted trailing-edge exit (S0..S5 -> S0..S1 -> all-white):
  // MUST stay dead straight across BOTH bar and trailing wing with ZERO sideways steering kick!
  setPat("################");
  stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == 210 && outputPWMR == 210, "Finish bar drives dead straight");

  setPat("######..........");  // tilted finish bar trailing edge (6 sensors on left wing)
  stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == 210 && outputPWMR == 210,
        "Tilted finish bar trailing wing (S0..S5) holds dead straight (zero steering kick)");
  setPat("##..............");  // final 2-sensor trailing tip before all-white
  stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == 210 && outputPWMR == 210,
        "Tilted finish bar trailing tip (S0..S1) holds dead straight into brake zone");

  // Also verify Start Bar wide-bar lock & clean inner-line release (ignoring trailing wing)!
  {
    setupCal();
    velocityPWM = 210;
    runInit();
    setPat(".......##.......");
    for (int k = 0; k < 400; k++) stepOnce();
    setPat("################");
    stepOnce();
    CHECK(wideBarHold && outputPWML == 210 && outputPWMR == 210,
          "Full Start/Finish bar engages wideBarHold straight lock");
    setPat("####...##.......");  // Start Bar exit: outer wing (S0..S3) + clean inner line (S7..S8) -> tracks S7..S8!
    stepOnce();
    CHECK(!wideBarHold && outputPWML == 210 && outputPWMR == 210,
          "Start Bar exit with clean inner outgoing line ignores trailing wing and tracks center smoothly");
    setPat("........##......");  // off-center inner line (S8..S9) -> resumes normal PD!
    stepOnce();
    CHECK(!wideBarHold && outputPWML > outputPWMR,
          "Off-center outgoing line after Start Bar resumes normal PD tracking immediately");
  }

  // Restore post-900ms finish-bar state before checking all-white 4-stage brake trigger
  setupCal();
  velocityPWM = 210;
  runInit();
  setPat(".......##.......");
  for (int k = 0; k < 1250; k++) stepOnce();
  setPat("################");
  stepOnce();
  setPat("######..........");
  stepOnce();

  // All-white brake zone: 6 consecutive frames trigger Stage 0 (PHASE_FINISH_CLEAR) + max vacuum (215)!
  setPat("................");
  for (int k = 0; k < FINISH_WHITE_CONFIRM_FRAMES; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_CLEAR && outputPWMImp == IMPELLER_BRAKE_PWM,
        "6 all-white frames trigger Stage 0 clearance & boost impeller to 215 PWM");

  // Advance past Stage 0 -> enters Stage 1 electromagnetic short-brake buffer (INH=1, 0 PWM, 215 vacuum)!
  for (int k = 0; k < 40 && sprintPhase == PHASE_FINISH_CLEAR; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_SHORT_PRE && TestBoard::motorDriverEnabled &&
        OCR1A == 0 && OCR1B == 0 && outputPWMImp == IMPELLER_BRAKE_PWM,
        "Stage 1 applies electromagnetic short-brake buffer (INH=1, 0 PWM) before reverse torque");

  // Advance past Stage 1 -> enters Stage 2 soft ramp-in reverse braking (first tick gentle, NOT instant -125)!
  for (int k = 0; k < 60 && sprintPhase == PHASE_FINISH_SHORT_PRE; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_REV && outputPWML < 0 && outputPWML > -40 &&
        outputPWMR == outputPWML && outputPWMImp == IMPELLER_BRAKE_PWM,
        "Stage 2 ramps reverse torque gently from 0 (protects Coreless 1023 brushes from plug shock)");

  // Advance mid Stage 2 -> reaches stronger reverse braking, then tapers toward Stage 3
  int minRevSeen = 0;
  for (int k = 0; k < 300 && sprintPhase == PHASE_FINISH_REV; k++) {
    stepOnce();
    if (outputPWML < minRevSeen) minRevSeen = outputPWML;
  }
  CHECK(minRevSeen <= -100 && minRevSeen >= CONTROL_MAX_PWM_BACKWARD,
        "Stage 2 reaches full scaled reverse peak within safe CONTROL_MAX_PWM_BACKWARD cap");

  // Stage 3 electromagnetic short-brake hold (INH=1, PWM=0, vacuum=215)!
  CHECK(sprintPhase == PHASE_FINISH_HOLD && TestBoard::motorDriverEnabled &&
        OCR1A == 0 && OCR1B == 0 && outputPWMImp == IMPELLER_BRAKE_PWM,
        "Stage 3 holds active coil short-brake (INH=1, 0 PWM) + 215 PWM vacuum clamp");

  // Advance past Stage 3 -> Stage 4 complete shutdown (INH=0, impeller=0, isRunning=false)!
  for (int k = 0; k < 600 && isRunning; k++) stepOnce();
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0,
        "Stage 4 cuts drivers & impeller cleanly once dead stopped");
}

static void testMebstartAndSafety() {
  printf("--- Suite 3: MEBSTART Instant Drag-Launch & Safety Interlocks ---\n");
  setupCal();
  velocityPWM = BASE_VELOCITY_PWM;  // 150

  static bool sawFastLaunch = false, sawParallelRamp = false, sawLockout = false, sawFalseGlitchStart = false;
  static int armedSpeed = 0;
  static uint64_t launchMs = 0;
  sawFastLaunch = sawParallelRamp = sawLockout = sawFalseGlitchStart = false;
  armedSpeed = 0;
  launchMs = 0;

  TestBoard::setMebstartActive(true);  // stuck LOW at power-on!
  TestBoard::stopAtUs = 4000000ULL;
  TestBoard::pollAdvanceUs = 100;

  TestBoard::clockPollHook = []() {
    const uint64_t ms = TestBoard::nowUs / 1000ULL;
    setPat(".......##.......");
    // 0..80ms: stuck LOW -> WAIT_IDLE must block!
    if (ms < 80) { TestBoard::setMebstartActive(true); return; }
    // 80..180ms: 5V idle -> enters ARMED
    if (ms < 180) { TestBoard::setMebstartActive(false); return; }
    // 180..210ms: press SW2 once -> 150 -> 160
    if (ms < 210) { TestBoard::setSW2(true); return; }
    if (ms < 350) { TestBoard::setSW2(false); armedSpeed = velocityPWM; return; }
    // 350..365ms: 15ms EMI LOW glitch (< 30ms) -> MUST NOT start!
    if (ms < 365) { TestBoard::setMebstartActive(true); return; }
    if (ms < 400) {
      TestBoard::setMebstartActive(false);
      if (isRunning) sawFalseGlitchStart = true;
      return;
    }
    // 400..900ms: real START -> MUST launch immediately (~430ms, ZERO 1000ms standstill!)
    if (ms < 900) {
      TestBoard::setMebstartActive(true);
      if (isRunning && launchMs == 0) launchMs = ms;
      if (ms >= 460 && ms <= 520 && isRunning && TestBoard::motorDriverEnabled && OCR2A > 0 && OCR2A < IMPELLER_RUN_PWM) {
        sawParallelRamp = true;
      }
      if (ms >= 480 && isRunning && TestBoard::motorDriverEnabled && outputPWML > 0) {
        sawFastLaunch = true;
      }
      return;
    }
    // 900..1500ms: referee STOP -> 80ms confirm + 300ms brake -> permanent lockout!
    if (ms < 1500) { TestBoard::setMebstartActive(false); return; }
    // 1500..2100ms: 3rd press during lockout MUST be ignored!
    if (ms < 2100) {
      TestBoard::setMebstartActive(true);
      if (!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0) sawLockout = true;
      return;
    }
    throw SimStopException{};
  };

  try { run(); } catch (const SimStopException &) {}
  TestBoard::clockPollHook = 0;

  CHECK(armedSpeed == 160, "ARMED SW2 increments speed cleanly (+10 PWM)");
  CHECK(!sawFalseGlitchStart, "15ms EMI LOW glitch rejected (< 30ms confirm)");
  CHECK(launchMs > 0 && launchMs < 460 && sawFastLaunch,
        "IZTECH START launches IMMEDIATELY (<60 ms total, ZERO 1000 ms standstill pre-vacuum!)");
  CHECK(sawParallelRamp, "Impeller ramps in parallel during launch (no standstill wait)");
  CHECK(sawLockout, "Referee STOP locks robot permanently (ignores 3rd press)");

  // Referee STOP DURING autonomous finish braking (Stage 2 reverse) MUST cut power immediately!
  {
    setupCal();
    velocityPWM = 210;
    runInit();
    TestBoard::setMebstartActive(true);  // START held LOW
    setPat(".......##.......");
    for (int k = 0; k < 1250; k++) stepOnce();
    // Trigger finish braking and enter PHASE_FINISH_REV
    setPat("................");
    for (int k = 0; k < FINISH_WHITE_CONFIRM_FRAMES; k++) stepOnce();
    for (int k = 0; k < 120 && sprintPhase != PHASE_FINISH_REV; k++) stepOnce();
    CHECK(sprintPhase == PHASE_FINISH_REV, "Entered PHASE_FINISH_REV before remote STOP test");

    // Referee presses STOP (5V HIGH) during Stage 2 reverse braking!
    TestBoard::setMebstartActive(false);
    for (int k = 0; k < 140 && isRunning; k++) {
      TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
      serviceRunControl();
    }
    CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0,
          "Referee STOP during autonomous finish braking cuts reverse motors & turbine immediately!");
  }

  // 3S thermal/runaway safety guard (MAX_RUN_SAFETY_MS = 7000 ms <= 8s manual limit!)
  setupCal();
  velocityPWM = 150;
  runInit();
  setPat(".......##.......");
  int thermalSteps = 0;
  for (int k = 0; k < 11000 && isRunning; k++) {
    stepOnce();
    thermalSteps++;
  }
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0 && thermalSteps < 10000,
        "7s runaway/3S thermal guard cuts motors and turbine strictly inside 8s manual limit");

  // Startup no-line failsafe (NO_LINE_START_FAILSAFE_MS = 500 ms): placed off-line on white -> aborts at ~500 ms!
  {
    setupCal();
    velocityPWM = 210;
    runInit();
    setPat("................");  // NEVER sees black line!
    for (int k = 0; k < 2000 && isRunning; k++) {
      stepOnce();
    }
    CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0 &&
          elapsedTime >= NO_LINE_START_FAILSAFE_MS && elapsedTime <= NO_LINE_START_FAILSAFE_MS + 5UL,
          "Startup no-line failsafe aborts cleanly at 500 ms instead of running blind for 7s");
  }

  // Mid-ramp finish brake speed scaling (short bench test < 250 ms): scales by actual ramped PWM!
  {
    setupCal();
    velocityPWM = 210;
    runInit();
    velPWMDecrement = 105;  // halfway through launch ramp -> actual speed = 105 PWM (50%)
    enterAutonomousFinishBrake();
    CHECK(brakeReversePeakPWM >= 55 && brakeReversePeakPWM <= 70,
          "Mid-ramp finish brake scales reverse thrust by actual ramped speed (~62 PWM, not 125 PWM)");
  }

  // Defense-in-depth: disableMotorDrivers() must also zero OCR2A directly!
  {
    setupCal();
    setPWM_Impeller(215);
    disableMotorDrivers();
    CHECK(OCR2A == 0 && !TestBoard::motorDriverEnabled, "IZTECH disableMotorDrivers() zeroes OCR2A and INH");
  }

  // 32-bit micros() unsigned wrap-around safety test
  {
    setupCal();
    TestBoard::nowUs = 0xFFFFFF00ULL;
    velocityPWM = 180;
    runInit();
    setPat(".......##.......");
    for (int k = 0; k < 25; k++) stepOnce();
    CHECK(isRunning && !sensorReadFault, "IZTECH micros() 32-bit unsigned rollover handled with zero fault");
  }

  // ADC fault cutoff
  setupCal();
  runInit();
  TestBoard::adcStuck = true;
  stepOnce();
  CHECK(sensorReadFault && !isRunning && !TestBoard::motorDriverEnabled, "ADC fault cuts motors immediately");
}

int main() {
  testDragRacePhysics();
  testFinishTriggerAndStages();
  testMebstartAndSafety();

  printf("\n========================================\n");
  printf("IZTECH TOTAL: %d passed, %d failed\n", g_pass, g_fail);
  printf("========================================\n");
  return g_fail == 0 ? 0 : 1;
}
