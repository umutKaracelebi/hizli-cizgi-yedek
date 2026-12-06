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

static DragResult runIztechDragSim(int pwm, double vmaxAt250MmS, bool vinylGlare, bool motorSkew) {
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
      const uint8_t oriented = (uint8_t)(bgO + cov * (double)(lineO - bgO));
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
    DragResult r2 = runIztechDragSim(210, 3100.0, true, false);
    printf("  [2S PWM=210 + glare]           sprint=%.2fs  rear=+%.1fcm  nose=+%.1fcm  sprintLat=%.1fmm  brakeLat=%.1fmm\n",
           r2.sprintTimeSec,
           (r2.finalRearMm - 8000.0) / 10.0,
           (r2.finalNoseMm - 8000.0) / 10.0,
           r2.maxSprintLatMm, r2.finalBrakeLatMm);
    CHECK(r2.stoppedAutonomously && r2.finalRearMm > 8000.0 && r2.finalNoseMm < 9000.0 && r2.maxSprintLatMm < 25.0,
          "2S @ 210 PWM also clears finish line with rear and stops inside 1m zone");
  }
}

static void testFinishTriggerAndStages() {
  printf("--- Suite 2: Finish Detection, 3-Stage Brake & Glare Rejection ---\n");
  setupCal();
  velocityPWM = 210;
  runInit();

  // Warm up past FINISH_ARM_MIN_RUN_MS (150 ms) on centered line
  setPat(".......##.......");
  for (int k = 0; k < 250; k++) stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWMImp == IMPELLER_RUN_PWM, "In sprint phase with run impeller PWM");

  // 2-frame white bounce mid-sprint (< 4 frames) -> MUST NOT trigger finish brake!
  setPat("................");
  stepOnce();
  stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == outputPWMR, "2-frame white glitch ignored, stays straight");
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
  setupCal();
  velocityPWM = 210;
  runInit();
  setPat(".......##.......");
  for (int k = 0; k < 250; k++) stepOnce();

  // Perpendicular finish bar (all 16 black) -> drives dead straight!
  setPat("################");
  stepOnce();
  CHECK(sprintPhase == PHASE_SPRINT && outputPWML == 210 && outputPWMR == 210, "Finish bar drives dead straight");

  // All-white brake zone: 4 consecutive frames trigger Stage 0 (PHASE_FINISH_CLEAR) + max vacuum (215)!
  setPat("................");
  for (int k = 0; k < FINISH_WHITE_CONFIRM_FRAMES; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_CLEAR && outputPWMImp == IMPELLER_BRAKE_PWM,
        "4 all-white frames trigger Stage 0 clearance & boost impeller to 215 PWM");

  // Advance past Stage 0 -> enters Stage 1 tapered reverse braking!
  for (int k = 0; k < 40 && sprintPhase == PHASE_FINISH_CLEAR; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_REV && outputPWML < 0 && outputPWMR == outputPWML && outputPWMImp == IMPELLER_BRAKE_PWM,
        "Stage 1 applies symmetric reverse braking + max 215 PWM vacuum");

  // Advance past Stage 1 -> enters Stage 2 electromagnetic short-brake (INH=1, PWM=0, vacuum=215)!
  for (int k = 0; k < 300 && sprintPhase == PHASE_FINISH_REV; k++) stepOnce();
  CHECK(sprintPhase == PHASE_FINISH_HOLD && TestBoard::motorDriverEnabled &&
        OCR1A == 0 && OCR1B == 0 && outputPWMImp == IMPELLER_BRAKE_PWM,
        "Stage 2 holds active coil short-brake (INH=1, 0 PWM) + 215 PWM vacuum clamp");

  // Advance past Stage 2 -> Stage 3 complete shutdown (INH=0, impeller=0, isRunning=false)!
  for (int k = 0; k < 600 && isRunning; k++) stepOnce();
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0,
        "Stage 3 cuts drivers & impeller cleanly once dead stopped");
}

static void testMebstartAndSafety() {
  printf("--- Suite 3: MEBSTART Exact Behavior & Safety Interlocks ---\n");
  setupCal();
  velocityPWM = BASE_VELOCITY_PWM;  // 150

  static bool sawCancel = false, sawRun = false, sawLockout = false;
  static int armedSpeed = 0;
  sawCancel = sawRun = sawLockout = false;
  armedSpeed = 0;

  TestBoard::setMebstartActive(true);
  TestBoard::stopAtUs = 6000000ULL;
  TestBoard::pollAdvanceUs = 100;

  TestBoard::clockPollHook = []() {
    const uint64_t ms = TestBoard::nowUs / 1000ULL;
    setPat(".......##.......");
    if (ms < 80) { TestBoard::setMebstartActive(true); return; }
    if (ms < 180) { TestBoard::setMebstartActive(false); return; }
    // Press SW2 once -> 150 -> 160
    if (ms < 210) { TestBoard::setSW2(true); return; }
    if (ms < 350) { TestBoard::setSW2(false); armedSpeed = velocityPWM; return; }
    // Start #1 -> PREVACUUM -> cancel with STOP
    if (ms < 650) { TestBoard::setMebstartActive(true); return; }
    if (ms < 900) {
      TestBoard::setMebstartActive(false);
      if (ms > 820 && !TestBoard::motorDriverEnabled && OCR2A == 0) sawCancel = true;
      return;
    }
    // Start #2 -> full 1s PREVACUUM -> RUN -> referee STOP -> lockout!
    if (ms < 2400) {
      TestBoard::setMebstartActive(true);
      if (ms > 2150 && isRunning && TestBoard::motorDriverEnabled) sawRun = true;
      return;
    }
    if (ms < 3200) { TestBoard::setMebstartActive(false); return; }
    if (ms < 3800) {
      TestBoard::setMebstartActive(true);  // 3rd press during lockout MUST be ignored!
      if (!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0) sawLockout = true;
      return;
    }
    throw SimStopException{};
  };

  try { run(); } catch (const SimStopException &) {}
  TestBoard::clockPollHook = 0;

  CHECK(armedSpeed == 160, "ARMED SW2 increments speed cleanly (+10 PWM)");
  CHECK(sawCancel, "PREVACUUM cancellable cleanly by STOP back to ARMED");
  CHECK(sawRun, "Second START launches RUN cleanly");
  CHECK(sawLockout, "Referee STOP locks robot permanently (ignores 3rd press)");

  // 3S thermal/runaway safety guard (MAX_RUN_SAFETY_MS = 9000 ms)
  setupCal();
  velocityPWM = 150;
  runInit();
  setPat(".......##.......");
  for (int k = 0; k < 13000 && isRunning; k++) stepOnce();
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0,
        "9s runaway/3S thermal guard cuts motors and turbine cleanly");

  // ADC fault cutoff
  setupCal();
  runInit();
  TestBoard::adcStuck = true;
  stepOnce();
  CHECK(sensorReadFault && !isRunning && !TestBoard::motorDriverEnabled, "ADC fault cuts motors immediately");

  // Prevacuum t=1000ms boundary EMI glitch & late-prevacuum STOP tests
  {
    setupCal();
    velocityPWM = BASE_VELOCITY_PWM;
    static bool launchedAfterGlitch = false;
    static bool impOverLimit = false;
    launchedAfterGlitch = false;
    impOverLimit = false;

    TestBoard::setMebstartActive(false);
    TestBoard::stopAtUs = 3000000ULL;
    TestBoard::pollAdvanceUs = 100;
    TestBoard::clockPollHook = []() {
      const uint64_t ms = TestBoard::nowUs / 1000ULL;
      setPat(".......##.......");
      if (OCR2A > IMPELLER_RUN_PWM) impOverLimit = true;
      if (ms < 80) { TestBoard::setMebstartActive(false); return; }
      if (ms >= 1135 && ms < 1145) { TestBoard::setMebstartActive(false); return; }
      if (ms < 1400) {
        TestBoard::setMebstartActive(true);
        if (ms > 1250 && isRunning && TestBoard::motorDriverEnabled && OCR2A == IMPELLER_RUN_PWM) {
          launchedAfterGlitch = true;
        }
        return;
      }
      throw SimStopException{};
    };
    try { run(); } catch (const SimStopException &) {}
    TestBoard::clockPollHook = 0;
    CHECK(launchedAfterGlitch && !impOverLimit,
          "IZTECH: 10ms EMI glitch at prevacuum t=1000ms rejected without lockout or impeller over-PWM");
  }

  {
    setupCal();
    isRunning = false;
    velocityPWM = BASE_VELOCITY_PWM;
    static bool launchedDuringLateStop = false;
    static bool sawLateCancel = false;
    static bool launchedOnRetry = false;
    launchedDuringLateStop = false;
    sawLateCancel = false;
    launchedOnRetry = false;

    TestBoard::setMebstartActive(false);
    TestBoard::stopAtUs = 4500000ULL;
    TestBoard::pollAdvanceUs = 100;
    TestBoard::clockPollHook = []() {
      const uint64_t ms = TestBoard::nowUs / 1000ULL;
      setPat(".......##.......");
      if (ms < 80) { TestBoard::setMebstartActive(false); return; }
      if (ms < 1100) { TestBoard::setMebstartActive(true); return; }
      if (ms < 1400) {
        TestBoard::setMebstartActive(false);
        if (isRunning) launchedDuringLateStop = true;
        if (ms > 1250 && !TestBoard::motorDriverEnabled && OCR2A == 0) sawLateCancel = true;
        return;
      }
      if (ms < 2800) {
        TestBoard::setMebstartActive(true);
        if (ms > 2600 && isRunning && TestBoard::motorDriverEnabled) launchedOnRetry = true;
        return;
      }
      throw SimStopException{};
    };
    try { run(); } catch (const SimStopException &) {}
    TestBoard::clockPollHook = 0;
    CHECK(!launchedDuringLateStop && sawLateCancel && launchedOnRetry,
          "IZTECH: late prevacuum STOP (<80ms left) cancels back to ARMED without RUN launch or lockout");
  }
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
