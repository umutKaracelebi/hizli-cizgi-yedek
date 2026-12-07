#include "firmware_harness.h"
#include <vector>
#include <cmath>
#include <cstdio>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static int g_pass = 0;
static int g_fail = 0;

#define CHECK(cond, msg)                                                           \
  do {                                                                             \
    if (cond) {                                                                    \
      ++g_pass;                                                                    \
    } else {                                                                       \
      ++g_fail;                                                                    \
      printf("FAIL [%s:%d]: %s\n", __FILE__, __LINE__, msg);                       \
    }                                                                              \
  } while (0)

// Helper: set standard nominal calibration (white raw ADC=244 -> oriented=11, black raw ADC=44 -> oriented=211)
static void setupNominalCalibration(bool blackLine = true) {
  TestBoard::reset();
  UIInit();
  sensorsInit();
  motorsInit();
  invertSensorReads = blackLine;
  resetCalibrationValues();
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    minSensorValues[i] = 11;
    maxSensorValues[i] = 211;
  }
  computeSensorCalibrationTables();
}

// Helper: set raw ADC values directly from a 16-char pattern ('.'=bg, '#'=line)
// with configurable background and line intensities in oriented space (0..255)
static void setPatternADC(const char *pat, uint8_t bgOriented = 11, uint8_t lineOriented = 211) {
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    const uint8_t oriented = (pat[i] == '#') ? lineOriented : bgOriented;
    TestBoard::adcRaw[i] = invertSensorReads ? (uint8_t)(255 - oriented) : oriented;
  }
}

// Helper: advance one control step cleanly
static void stepControlLoop() {
  TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
  currentTime = millis();
  elapsedTime = currentTime - startTime;
  updatePeriod();
}

// Helper: advance through the 150 ms launch ramp cleanly at 750 us steps on centered line
static void warmUpLaunchRamp() {
  setPatternADC(".......##.......");
  for (int k = 0; k < 220; k++) stepControlLoop();
}

// ============================================================================
// SUITE 1: CALIBRATION & AMBIENT LIGHTING RESILIENCE TESTS
// ============================================================================
static void testFastSweepingCalibration() {
  printf("--- Suite 1: Calibration & Ambient Lighting ---\n");
  TestBoard::reset();
  UIInit();
  sensorsInit();
  motorsInit();
  invertSensorReads = true;  // SW2 black line mode

  // Simulate a brisk hand sweep: a 20 mm black line sweeps across S0..S15 in ~120 ms,
  // each sensor sees black for only ~12 ms (old 88 ms collector missed this!).
  // Also inject a 1-scan glitch spike on sensor 3 to verify glitch rejection.
  static int sweepCalls = 0;
  sweepCalls = 0;
  TestBoard::clockPollHook = []() {
    const uint64_t ms = TestBoard::nowUs / 1000ULL;
    // Calibration starts after 500 ms LED cue
    if (ms < 500) {
      setPatternADC("................", 12, 212);
      return;
    }
    if (ms >= 800) {
      TestBoard::setSW2(true);  // press button to end calibration
      return;
    }
    // Sweep line position smoothly from -2 to 17 over 250 ms
    const double t = (double)(ms - 500) / 250.0;
    const double lineCenter = -1.5 + t * 18.0;
    for (int i = 0; i < TOTAL_SENSORS; i++) {
      const double dist = fabs((double)i - lineCenter);
      uint8_t oriented = (dist <= 1.25) ? 210 : 12;
      // Inject single-call optical/ESD glitch on sensor 3 at ms==520
      if (i == 3 && sweepCalls == 10) oriented = 255;
      TestBoard::adcRaw[i] = (uint8_t)(255 - oriented);
    }
    sweepCalls++;
  };

  calibrateSensors();
  TestBoard::clockPollHook = 0;
  TestBoard::setSW2(false);

  CHECK(calibrationValid(), "Fast 250ms hand sweep must produce valid calibration across all 16 sensors");
  int minC = 255;
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    const int c = (int)maxSensorValues[i] - (int)minSensorValues[i];
    if (c < minC) minC = c;
    CHECK(maxSensorValues[i] >= 195 && maxSensorValues[i] <= 215, "Each sensor max captured true black without glitch spike");
    CHECK(minSensorValues[i] >= 10 && minSensorValues[i] <= 15, "Each sensor min captured true white floor");
  }
  CHECK(minC >= 185, "All 16 sensors achieved high contrast >= 185 on brisk sweep");

  // Calibration balance gate: simulate 1 sensor missing the line (contrast 50 vs median 200)
  maxSensorValues[5] = 61;  // contrast = 50 (< 35% of 200 = 70)
  computeSensorCalibrationTables();
  CHECK(!calibrationValid(), "Imbalanced missed sensor (contrast 50 vs median 200) rejected by balance gate");

  // Dim uniform arena: all 16 sensors have contrast 65 -> balanced & >= 40 -> valid!
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    minSensorValues[i] = 30;
    maxSensorValues[i] = 95;
  }
  computeSensorCalibrationTables();
  CHECK(calibrationValid(), "Dim uniform competition arena (contrast 65 on all 16) accepted");
}

static void testAmbientLightingResilience() {
  // 1) Deep shadow (+65 background shift: white rises 11 -> 76, black 211 -> 250)
  setupNominalCalibration(true);
  for (int k = 0; k < 40; k++) {
    setPatternADC(".......##.......", 76, 250);
    readCalibratedSensors();
  }
  SensorFrame f = extractSensorFrame(sensorValues);
  CHECK(f.activeCount == 2 && f.mask == 0x0180, "Deep shadow (+65): clean 2-sensor center line, zero false positives");
  CHECK(f.fullPosition == 7500, "Deep shadow (+65): exact centroid 7500");

  // White dashed gap inside deep shadow -> MUST be all-white (0 active)
  setPatternADC("................", 76, 250);
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_BLANK && f.activeCount == 0, "Deep shadow (+65): white gap stays PAT_BLANK");

  // All-black + intersection inside deep shadow -> MUST be all-black (16 active)
  setPatternADC("################", 76, 250);
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_INTERSECTION && f.activeCount == 16, "Deep shadow (+65): intersection stays PAT_INTERSECTION");

  // 2) Harsh overhead spotlight / glossy glare (black drops 211 -> 95, white=11 -> 58% contrast loss!
  //    Static 50% threshold = 111 would completely lose this line!)
  setupNominalCalibration(true);
  for (int k = 0; k < 40; k++) {
    setPatternADC(".......##.......", 11, 95);
    readCalibratedSensors();
  }
  f = extractSensorFrame(sensorValues);
  CHECK(f.activeCount == 2 && f.mask == 0x0180, "Harsh glare (58% contrast loss): line STILL cleanly detected at S7..S8");

  // White gap under harsh glare
  setPatternADC("................", 11, 95);
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_BLANK, "Harsh glare: white gap cleanly PAT_BLANK");

  // Intersection under harsh glare (all sensors drop to 115 -> still above tracked midpoint!)
  setPatternADC("################", 11, 115);
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_INTERSECTION && f.activeCount == 16, "Harsh glare: intersection cleanly PAT_INTERSECTION");

  // 3) Asymmetric shadow gradient across pure white floor (+35 left to 0 right) -> must NOT hallucinate a line!
  setupNominalCalibration(true);
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    const uint8_t oriented = (uint8_t)(11 + (15 - i) * 2);  // 41..11 gradient (spread 30 < DYNAMIC_MIN_CONTRAST)
    TestBoard::adcRaw[i] = (uint8_t)(255 - oriented);
  }
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_BLANK, "Shadow gradient on white floor does NOT create phantom line");

  // 3b) Deep shadow boundary across pure white floor (+65 left half -> norm 82 vs 0 right half,
  //     spread 82 >= DYNAMIC_MIN_CONTRAST) -> MUST NOT hallucinate a phantom black line!
  setupNominalCalibration(true);
  for (int i = 0; i < TOTAL_SENSORS; i++) {
    const uint8_t oriented = (i < 8) ? 76 : 11;  // +65 shadow half-bar on pure white floor
    TestBoard::adcRaw[i] = (uint8_t)(255 - oriented);
  }
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_BLANK && f.activeCount == 0,
        "Deep +65 shadow half-bar on white floor (norm 82) does NOT create phantom line");

  // 4) White-line mode (SW1, invertSensorReads=false) symmetry test
  setupNominalCalibration(false);
  setPatternADC("......###.......", 11, 211);
  readCalibratedSensors();
  f = extractSensorFrame(sensorValues);
  CHECK(f.pattern == PAT_LINE && f.activeCount == 3 && f.fullPosition == 7000, "SW1 white-line mode tracks identically");

  // 5) Timing check: verify pipelined 16-sensor ADC scan completes well inside 750 us!
  setupNominalCalibration(true);
  setPatternADC(".......##.......", 11, 211);
  const uint64_t t0 = TestBoard::nowUs;
  TestBoard::adcConversionCount = 0;
  readCalibratedSensors();
  const uint64_t scanUs = TestBoard::nowUs - t0;
  CHECK(TestBoard::adcConversionCount == 16, "Exactly 16 ADC conversions per scan (no dummy conversion)");
  CHECK(scanUs < 350, "Simulated pipelined 16-sensor ADC + settle time < 350 us (well inside 750 us loop)");
}

// ============================================================================
// SUITE 2: PURE GEOMETRY LOGIC & REAL GPT-V5 LOG REPLAY TESTS
// ============================================================================
static void testGeometryAndLogReplay() {
  printf("--- Suite 2: Geometry Logic & Real Log Replay ---\n");

  // L1: Curve -> Center straight -> White Dashed Line at ALL speeds (60, 150, 210, 250 PWM)
  const int speeds[] = {60, 100, 150, 210, 250};
  for (int sIdx = 0; sIdx < 5; sIdx++) {
    setupNominalCalibration(true);
    velocityPWM = speeds[sIdx];
    runInit();
    warmUpLaunchRamp();
    // First take a smooth left curve (this broke turquoise-v5.5 because sawLeft never cleared!)
    setPatternADC("..##............");
    for (int k = 0; k < 10; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_LEFT, "Left curve sets exitDir=DIR_LEFT");

    // Straighten onto center before dashed line (22 frames = 16.5 ms)
    setPatternADC(".......##.......");
    for (int k = 0; k < 22; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER, "Straight center clears exitDir back to DIR_CENTER");

    // Enter white dashed gap for 100 frames (75 ms)
    setPatternADC("................");
    bool allStraight = true;
    for (int k = 0; k < 100; k++) {
      stepControlLoop();
      if (trackState.mode != MODE_DASH_STRAIGHT || outputPWML != outputPWMR || outputPWML != speeds[sIdx]) {
        allStraight = false;
      }
    }
    CHECK(allStraight, "Dashed gap drives dead straight (L==R==velocityPWM) at every speed 60..250");

    // Single-frame noise speck during white gap -> rejected!
    setPatternADC("#...............");
    stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT && outputPWML == outputPWMR, "1-frame glitch during dash ignored");
    setPatternADC("................");
    stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT, "Remains in MODE_DASH_STRAIGHT after glitch");

    // Re-acquire next dash slightly off-center (S5..S6) -> 2 frames confirm
    setPatternADC(".....##.........");
    stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT, "Frame 1 of dash reacquire waits for 2nd consistent frame");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW, "Frame 2 cleanly re-acquires MODE_FOLLOW");
  }

  // L2 & L7: Replay EXACT Run 6 & Run 8 real failure sequence from gpt-v5 logs!
  // Real log Seq 6: [............####] -> [..........#.####] -> [..........######] ->
  //                 [.........#######] -> [............####] -> [...............#] -> [................]
  {
    setupNominalCalibration(true);
    velocityPWM = 210;
    runInit();
    warmUpLaunchRamp();

    const char *seq6Masks[] = {
      ".......##.......",
      "............####",
      "..........#.####",  // 1-sensor dip observed in real Run 6!
      "..........######",
      ".........#######",
      ".........#######",
      "............####",
      "...............#",  // S15 only: old gpt-v5 launched 210/210 straight here!
      "................",  // blank: old gpt-v5 kept driving 210/210 straight for 15 ms!
      "................",
      "................"
    };
    for (int k = 0; k < 11; k++) {
      setPatternADC(seq6Masks[k]);
      stepControlLoop();
      if (k == 2) {
        // Real 1-sensor dip mask [..........#.####]
        CHECK(trackState.mode == MODE_FOLLOW && outputPWML > outputPWMR,
              "Run 6 replay [..........#.####]: bridged cleanly & steers RIGHT");
      }
      if (k == 7) {
        // S15 only: MUST steer hard RIGHT (NOT 210/210 straight!)
        CHECK(outputPWML > outputPWMR && outputPWMR < 0,
              "Run 6 replay [...............#]: S15 steers hard RIGHT (fixes gpt-v5 straight-launch bug!)");
      }
      if (k >= 8) {
        // Blank immediately after S15: 0 ms delay, immediate tight RIGHT pivot!
        CHECK(trackState.mode == MODE_TURN_RIGHT && outputPWML > 0 && outputPWMR < 0,
              "Run 6 replay blank: immediate tight RIGHT pivot with 0 ms straight launch");
      }
    }
    // Pivot re-acquisition: Frame 1 seeing S15 brakes spin, Frame 2 enters MODE_FOLLOW
    setPatternADC("...............#");
    stepControlLoop();
    CHECK(trackState.mode == MODE_TURN_RIGHT && outputPWMR == 0, "Pivot reacquire frame 1 brakes spin (inner=0)");
    setPatternADC("..............##");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW, "Pivot reacquire frame 2 smoothly enters MODE_FOLLOW");
  }

  // L3: 90-deg L-corner arm [.......#########] MUST NOT be misclassified as intersection!
  {
    setupNominalCalibration(true);
    velocityPWM = 210;
    runInit();
    warmUpLaunchRamp();

    setPatternADC(".......##.......");
    for (int k = 0; k < 6; k++) stepControlLoop();

    // Hit 90-deg RIGHT corner arm (CORNER_CONFIRM_FRAMES = 5)
    setPatternADC(".......#########");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && trackState.exitDir == DIR_RIGHT, "90-deg RIGHT arm NOT intersection, latches DIR_RIGHT");
    for (int fIdx = 2; fIdx <= CORNER_CONFIRM_FRAMES; fIdx++) stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && outputPWML == 250 && outputPWMR < 0,
          "90-deg RIGHT arm confirms on frame CORNER_CONFIRM_FRAMES and engages decisive corner carve (250 / negative inner)");

    // Verify D-term resets ONLY on corner-carve entry frame and re-enables on subsequent frames!
    {
      TrackState ts;
      trackStateReset(ts);
      setPatternADC(".......##.......");
      readCalibratedSensors();
      trackLogicStep(ts, extractSensorFrame(sensorValues));

      setPatternADC(".......#########");
      readCalibratedSensors();
      const SensorFrame cf1 = extractSensorFrame(sensorValues);
      bool holdFramesOk = true;
      for (int fIdx = 1; fIdx < CORNER_CONFIRM_FRAMES; fIdx++) {
        TrackDecision dh = trackLogicStep(ts, cf1);
        if (dh.cornerCarveActive || !dh.resetDerivative) holdFramesOk = false;
      }
      TrackDecision dConfirm = trackLogicStep(ts, cf1);
      setPatternADC("........########");
      readCalibratedSensors();
      const SensorFrame cf2 = extractSensorFrame(sensorValues);
      TrackDecision dNext1 = trackLogicStep(ts, cf2);
      TrackDecision dNext2 = trackLogicStep(ts, cf2);
      CHECK(holdFramesOk, "90-deg corner hold frames 1..(N-1) hold steady with resetDerivative=true");
      CHECK(dConfirm.cornerCarveActive && dConfirm.resetDerivative, "90-deg corner confirm frame enters carve with resetDerivative=true");
      CHECK(dNext1.cornerCarveActive && !dNext1.resetDerivative, "90-deg corner next frame keeps carve with D-term ACTIVE (resetDerivative=false)");
      CHECK(dNext2.cornerCarveActive && !dNext2.resetDerivative, "90-deg corner following frames keep D-term ACTIVE (no counter stall)");
    }

    // Also verify updatePeriod() actually computes non-zero filteredDeltaError on frame after corner confirm
    setPatternADC("........########");
    stepControlLoop();
    CHECK(filteredDeltaError != 0, "90-deg corner post-confirm frame computes active non-zero D-term in updatePeriod()");

    // Symmetric 90-deg LEFT corner arm [#########.......]
    setupNominalCalibration(true);
    velocityPWM = 210;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".......##.......");
    for (int k = 0; k < 6; k++) stepControlLoop();
    setPatternADC("#########.......");
    for (int fIdx = 1; fIdx <= CORNER_CONFIRM_FRAMES; fIdx++) stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && trackState.exitDir == DIR_LEFT && outputPWMR == 250 && outputPWML < 0,
          "90-deg LEFT arm confirms cleanly and engages decisive left corner carve");
  }

  // L4 & L7: Replay Run 9 (+ intersection exit!) — tilted entry, tilted trailing edge, instant 2-frame exit!
  {
    setupNominalCalibration(true);
    velocityPWM = 220;
    runInit();
    warmUpLaunchRamp();

    setPatternADC(".......##.......");
    for (int k = 0; k < 6; k++) stepControlLoop();

    // Tilted entry: 1 frame left arm -> immediately full intersection on next frame
    setPatternADC("#########.......");
    stepControlLoop();
    // Should hold steady on frame 1 (no premature left yank before right wing arrives!)
    CHECK(outputPWML == outputPWMR, "Tilted intersection frame 1 holds steady without false left yank");

    setPatternADC("..############..");  // 18-deg tilted + intersection
    stepControlLoop();
    CHECK(trackState.mode == MODE_INTERSECTION && outputPWML == 220 && outputPWMR == 220,
          "Tilted + intersection cleanly enters MODE_INTERSECTION dead straight");

    // Tilted trailing edge on exit (right wing still black) -> MUST stay straight!
    setPatternADC(".......#########");
    stepControlLoop();
    CHECK(trackState.mode == MODE_INTERSECTION && outputPWML == 220 && outputPWMR == 220,
          "Tilted trailing edge ignored inside MODE_INTERSECTION");

    // Narrow outgoing line (like Run 9 mask=768 S8..S9 -> 1536 S9..S10)
    // Old gpt-v5 stayed locked straight for 50 ms! v1 MUST unlock in 2 frames (1.5 ms)!
    setPatternADC("........##......");
    stepControlLoop();
    CHECK(trackState.mode == MODE_INTERSECTION, "Intersection exit frame 1 confirms");
    setPatternADC(".........##.....");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && outputPWML > outputPWMR,
          "Run 9 replay: unlocks intersection in 2 frames (1.5 ms) and immediately steers right!");
  }

  // L5: Multi-cluster split pattern [.......##.....##] (real gpt-v4.2-debug log!)
  {
    setupNominalCalibration(true);
    velocityPWM = 150;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".......##.......");
    for (int k = 0; k < 5; k++) stepControlLoop();
    setPatternADC(".......##.....##");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && outputPWML == 150 && outputPWMR == 150,
          "Split pattern [.......##.....##] tracks nearest center cluster with zero swerve");
  }

  // L5b: Fibonacci 2027 2x2cm RIGHT marker square (30..50mm -> S12..S14, dist ~5500 > SPLIT_BRANCH_MAX_DIST)
  //      immediately before a dashed gap MUST NOT poison exitDir into a false right pivot!
  {
    setupNominalCalibration(true);
    velocityPWM = 210;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".......##.......");
    for (int k = 0; k < 15; k++) stepControlLoop();
    // Pass 2x2 cm Fibonacci marker square on RIGHT side (S12..S14) for 15 frames
    setPatternADC(".......##...###.");
    for (int k = 0; k < 15; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER,
          "Fibonacci 40mm RIGHT marker square does NOT latch exitDir=DIR_RIGHT");
    // Only 4 frames of clean center line before dashed white gap (< CENTER_CLEAR_FRAMES)
    setPatternADC(".......##.......");
    for (int k = 0; k < 4; k++) stepControlLoop();
    setPatternADC("................");
    for (int k = 0; k < 20; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT && outputPWML == 210 && outputPWMR == 210,
          "Dashed gap right after Fibonacci marker drives dead straight (no false right pivot!)");
  }

  // L5c: Robotex 15 mm thin line lighting only 1 center sensor (S7) MUST still clear exitDir!
  {
    setupNominalCalibration(true);
    velocityPWM = 150;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("..##............");
    for (int k = 0; k < 5; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_LEFT, "Left offset sets exitDir=DIR_LEFT before Robotex thin-line test");
    setPatternADC(".......#........");  // 1-sensor 15mm center line
    for (int k = 0; k < CURVE_CLEAR_FRAMES; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER, "Robotex 15mm 1-sensor center line clears exitDir back to DIR_CENTER");
  }

  // L5d: FIELD BUG REGRESSION — White dashed line U-turn causes (all 6 real-world scenarios!)
  {
    // D1: Smooth curve -> 5-sensor wide real 20mm center line [.....#####......] -> white gap -> MUST go straight!
    setupNominalCalibration(true);
    velocityPWM = 120;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".###............");
    for (int k = 0; k < 5; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_LEFT && !trackState.exitFromCorner, "Smooth left curve sets non-corner DIR_LEFT");
    setPatternADC(".....#####......");  // 5-sensor wide real 20mm line (previously NEVER cleared exitDir!)
    for (int k = 0; k < CURVE_CLEAR_FRAMES; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER, "5-sensor wide real 20mm line clears curve exitDir back to DIR_CENTER");
    setPatternADC("................");
    for (int k = 0; k < 30; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT && outputPWML == 120 && outputPWMR == 120,
          "D1: White dashed gap after 5-sensor wide line drives DEAD STRAIGHT (no U-turn!)");

    // D2: Curve exit settling slightly off-center at S4..S7 (pos=5500, 16mm off center!) -> white gap -> straight!
    setupNominalCalibration(true);
    velocityPWM = 120;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".###............");
    for (int k = 0; k < 5; k++) stepControlLoop();
    setPatternADC("....####........");  // S4..S7 (previously latched DIR_LEFT because startIdx=4 < 5!)
    for (int k = 0; k < CURVE_CLEAR_FRAMES; k++) stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER, "D2: Settling off-center S4..S7 (16mm) clears curve exitDir");
    setPatternADC("................");
    for (int k = 0; k < 30; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT && outputPWML == 120 && outputPWMR == 120,
          "D2: White dashed gap from S4..S7 drives DEAD STRAIGHT (no U-turn!)");

    // D3: Normal PD wobble (+-1400 around center) after curve -> white gap -> straight!
    setupNominalCalibration(true);
    velocityPWM = 120;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("............###.");
    for (int k = 0; k < 5; k++) stepControlLoop();
    for (int k = 0; k < CURVE_CLEAR_FRAMES; k++) {
      setPatternADC((k % 2 == 0) ? ".....###........" : "........###.....");  // pos=6000 <-> 9000 (+-1500!)
      stepControlLoop();
    }
    CHECK(trackState.exitDir == DIR_CENTER, "D3: Normal +-1500 PD wobble after curve clears exitDir cleanly");
    setPatternADC("................");
    for (int k = 0; k < 20; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT, "D3: White gap after PD wobble stays MODE_DASH_STRAIGHT");

    // D4: 1-frame asymmetric dying-edge pixel at S2 right on cut end of black dash -> MUST NOT pivot!
    setupNominalCalibration(true);
    velocityPWM = 120;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("......####......");
    for (int k = 0; k < 10; k++) stepControlLoop();
    setPatternADC("..#.............");  // 1-frame dying edge pixel at S2
    stepControlLoop();
    CHECK(trackState.exitDir == DIR_CENTER, "D4: 1-frame dying-edge pixel at S2 does NOT latch DIR_LEFT");
    setPatternADC("................");
    for (int k = 0; k < 20; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT && outputPWML == 120 && outputPWMR == 120,
          "D4: White gap after 1-frame edge glitch drives DEAD STRAIGHT");

    // D5: Stray 2-frame outer-edge speck (S0) during MODE_DASH_STRAIGHT rejected; 4-frame real edge accepted!
    setPatternADC("#...............");
    stepControlLoop();
    stepControlLoop();
    CHECK(trackState.mode == MODE_DASH_STRAIGHT, "D5: 2-frame outer-edge speck mid-dash rejected (needs 4 frames)");
    setPatternADC("................");
    stepControlLoop();
    setPatternADC("##..............");
    for (int k = 0; k < DASH_EDGE_REACQUIRE_FRAMES; k++) stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW, "D5: Persistent 4-frame drifted continuation line at edge accepted");
  }

  // L5e: Off-center 90-deg L-corners (S0..S11 and S4..S15) MUST NOT be misclassified as PAT_INTERSECTION!
  {
    setupNominalCalibration(true);
    velocityPWM = 180;
    runInit();
    warmUpLaunchRamp();
    setPatternADC(".........###....");  // approaching 90-deg LEFT corner slightly right of center (S9..S11)
    for (int k = 0; k < 6; k++) stepControlLoop();
    setPatternADC("############....");  // S0..S11 (12 active, S12..S15 ALL WHITE!)
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && trackState.exitDir == DIR_LEFT && trackState.exitFromCorner,
          "Off-center 90-deg LEFT corner [############....] is PAT_CORNER_LEFT (NOT intersection!)");
    setPatternADC("................");
    stepControlLoop();
    CHECK(trackState.mode == MODE_TURN_LEFT && outputPWMR > 0 && outputPWML < 0,
          "Overshooting off-center 90-deg LEFT corner immediately pivots LEFT (never drives straight off!)");

    // Symmetric off-center 90-deg RIGHT corner [....############] (S4..S15, S0..S3 ALL WHITE!)
    setupNominalCalibration(true);
    velocityPWM = 180;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("....###.........");
    for (int k = 0; k < 6; k++) stepControlLoop();
    setPatternADC("....############");
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW && trackState.exitDir == DIR_RIGHT && trackState.exitFromCorner,
          "Off-center 90-deg RIGHT corner [....############] is PAT_CORNER_RIGHT (NOT intersection!)");

    // Wide 5-sensor normal line at S2..S6 stays PAT_LINE (NOT false PAT_CORNER_LEFT!)
    setPatternADC("..#####.........");
    readCalibratedSensors();
    SensorFrame wf = extractSensorFrame(sensorValues);
    CHECK(wf.pattern == PAT_LINE, "5-sensor wide normal line at S2..S6 stays PAT_LINE (not false 90-deg corner)");

    // Wide 6-sensor outgoing line after + intersection cleanly exits MODE_INTERSECTION in 2 frames!
    setupNominalCalibration(true);
    velocityPWM = 180;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("################");
    stepControlLoop();
    CHECK(trackState.mode == MODE_INTERSECTION, "Entered MODE_INTERSECTION on crossing");
    setPatternADC(".....######.....");  // 6-sensor slightly wide outgoing line
    stepControlLoop();
    stepControlLoop();
    CHECK(trackState.mode == MODE_FOLLOW, "6-sensor wide outgoing line cleanly exits MODE_INTERSECTION in 2 frames");
  }

  // L6: Differential-preserving motor saturation verification
  {
    int l = 0, r = 0;
    mixDifferentialMotors(210, 150, l, r);
    CHECK(l == 250 && r == -50 && (l - r) == 300, "Differential-preserving mix preserves 100% torque at 210 PWM");
    mixDifferentialMotors(250, 100, l, r);
    CHECK(l == 250 && r == 50 && (l - r) == 200, "Differential-preserving mix preserves 100% torque at 250 PWM");
    mixDifferentialMotors(250, 0, l, r);
    CHECK(l == 250 && r == 250, "Full 250 PWM preserved on straights");
  }
}

// ============================================================================
// SUITE 3: MEBSTART, KUMANDA, BUTTONS & HARDWARE SAFETY INTERLOCK TESTS
// ============================================================================
static void testMebstartAndSafety() {
  printf("--- Suite 3: MEBSTART & Hardware Safety ---\n");

  // Full lifecycle test: WAIT_IDLE (rejects stuck LOW) -> ARMED (SW2 +20, SW1 -10) ->
  // START (rejects 40ms glitch, accepts 60ms LOW) -> PREVACUUM (cancelled by STOP -> back to ARMED!) ->
  // 2nd START -> PREVACUUM completes -> RUN -> Kumanda 2nd press STOP (80ms) -> 500ms brake -> LOCKOUT!
  setupNominalCalibration(true);
  velocityPWM = BASE_VELOCITY_PWM;  // 100

  static int speedAfterArm = 0;
  static int impDuringVac = 0;
  static bool drvEnabledDuringVac = false;
  static bool sawArmedLedImmediate = false;
  static bool sawCancelDisabled = false;
  static bool sawRunActive = false;
  static bool lockoutVerified = false;
  speedAfterArm = 0; impDuringVac = 0; drvEnabledDuringVac = false; sawArmedLedImmediate = false;
  sawCancelDisabled = false; sawRunActive = false; lockoutVerified = false;

  TestBoard::setMebstartActive(true);  // start stuck LOW at t=0!
  TestBoard::stopAtUs = 6000000ULL;    // safety cap 6s
  TestBoard::pollAdvanceUs = 100;      // 100 us per millis/micros poll during run() state machine

  TestBoard::clockPollHook = []() {
    const uint64_t ms = TestBoard::nowUs / 1000ULL;
    setPatternADC(".......##.......");

    // 0..100ms: stuck LOW -> WAIT_IDLE must stay stuck in WAIT_IDLE!
    if (ms < 100) {
      TestBoard::setMebstartActive(true);
      return;
    }
    // 100..200ms: go HIGH (5V idle) -> enters ARMED at ~150ms (LED0 lights immediately!)
    if (ms < 200) {
      TestBoard::setMebstartActive(false);
      if (ms >= 160 && (PORTD & (1 << PORTD2)) != 0) sawArmedLedImmediate = true;
      return;
    }
    // 200..230ms: press SW2 once -> velocityPWM 100 -> 110
    if (ms < 230) {
      TestBoard::setSW2(true);
      return;
    }
    if (ms < 360) {
      TestBoard::setSW2(false);
      return;
    }
    // 360..390ms: press SW2 again -> 120
    if (ms < 390) {
      TestBoard::setSW2(true);
      return;
    }
    if (ms < 520) {
      TestBoard::setSW2(false);
      return;
    }
    // 520..560ms: 40ms LOW glitch (< 60ms) -> must NOT start!
    if (ms < 560) {
      TestBoard::setMebstartActive(true);
      return;
    }
    if (ms < 600) {
      TestBoard::setMebstartActive(false);
      speedAfterArm = velocityPWM;
      return;
    }
    // 600..900ms: real START #1 -> enters PREVACUUM at ~660ms (INH MUST stay 0 during prevacuum!)
    if (ms < 900) {
      TestBoard::setMebstartActive(true);
      if (ms > 700 && OCR2A > 0) {
        impDuringVac = (int)OCR2A;
        if (TestBoard::motorDriverEnabled) drvEnabledDuringVac = true;
      }
      return;
    }
    // 900..1150ms: STOP during PREVACUUM -> MUST cancel and return to WAIT_IDLE/ARMED!
    if (ms < 1150) {
      TestBoard::setMebstartActive(false);
      if (ms > 1050 && !TestBoard::motorDriverEnabled && OCR2A == 0) {
        sawCancelDisabled = true;
      }
      return;
    }
    // 1150..2600ms: real START #2 -> PREVACUUM (1000ms) -> RUN at ~2210ms!
    if (ms < 2600) {
      TestBoard::setMebstartActive(true);
      if (ms > 2400 && isRunning && TestBoard::motorDriverEnabled && OCR2A == IMPELLER_PWM) {
        sawRunActive = true;
      }
      return;
    }
    // 2600..3800ms: Kumanda 2nd press STOP -> 80ms confirm (~2680ms) -> 500ms brake (~3180ms) -> LOCKOUT!
    if (ms < 3800) {
      TestBoard::setMebstartActive(false);
      return;
    }
    // 3800..4500ms: Kumanda 3rd press (LOW) during LOCKOUT -> robot MUST NEVER restart!
    if (ms < 4500) {
      TestBoard::setMebstartActive(true);
      if (!isRunning && !TestBoard::motorDriverEnabled && OCR1A == 0 && OCR1B == 0 && OCR2A == 0) {
        lockoutVerified = true;
      }
      return;
    }
    throw SimStopException{};
  };

  try {
    run();
  } catch (const SimStopException &) {
    // Expected exit from infinite lockout loop
  }
  TestBoard::clockPollHook = 0;

  CHECK(speedAfterArm == 120, "ARMED SW2 incremented speed cleanly to 120 and ignored 40ms glitch");
  CHECK(sawArmedLedImmediate, "ARMED immediately lights LED0 on entry for clear operator feedback");
  CHECK(impDuringVac > 0 && !drvEnabledDuringVac,
        "PREVACUUM ramped suction impeller smoothly while keeping wheel drivers asleep (INH=0)");
  CHECK(sawCancelDisabled, "STOP during PREVACUUM cancelled cleanly (INH=0, impeller=0) and returned to ARMED");
  CHECK(sawRunActive, "Second START completed PREVACUUM and entered RUN with full impeller");
  CHECK(lockoutVerified && !isRunning && !TestBoard::motorDriverEnabled && OCR2A == 0,
        "Kumanda 2nd press stopped robot and PERMANENT LOCKOUT ignored 3rd press");

  // Defense-in-depth: disableMotorDrivers() must also zero OCR2A directly!
  {
    setupNominalCalibration(true);
    setPWM_Impeller(200);
    CHECK(OCR2A == 200, "Impeller OCR2A set to 200 before disableMotorDrivers() check");
    disableMotorDrivers();
    CHECK(OCR2A == 0 && !TestBoard::motorDriverEnabled, "disableMotorDrivers() zeroes OCR2A and INH");
  }

  // Calibration LED flow: failed calibration must NOT play all-3-LED confirmAnimation!
  {
    TestBoard::reset();
    UIInit();
    sensorsInit();
    motorsInit();
    invertSensorReads = true;
    static bool sawAllThreeOn = false;
    sawAllThreeOn = false;
    TestBoard::clockPollHook = []() {
      const uint64_t ms = TestBoard::nowUs / 1000ULL;
      setPatternADC("................", 12, 12);  // flat white -> calibration WILL FAIL!
      if (ms >= 600) TestBoard::setSW2(true);
      if (ms >= 620) {
        const bool l0 = (PORTD & (1 << PORTD2)) != 0;
        const bool l1 = (PORTB & (1 << PORTB0)) != 0;
        const bool l2 = (PORTB & (1 << PORTB5)) != 0;
        if (l0 && l1 && l2) sawAllThreeOn = true;
      }
    };
    calibrateSensors();
    TestBoard::clockPollHook = 0;
    TestBoard::setSW2(false);
    CHECK(!calibrationValid() && !sawAllThreeOn,
          "Failed calibration does NOT flash misleading all-LED confirmAnimation");
  }

  // Emergency STOP during reverse/pivot -> immediate cutoff (no forward lurch!)
  setupNominalCalibration(true);
  velocityPWM = 210;
  runInit();
  outputPWML = 165;
  outputPWMR = -120;
  requestStop(false);  // even normal stop during reverse cuts immediately!
  CHECK(!isRunning && outputPWML == 0 && outputPWMR == 0 && outputPWMImp == 0 && !TestBoard::motorDriverEnabled,
        "STOP during reverse/pivot cuts immediately without lurching forward");

  // Failsafe test 1: Dash-straight all-white runaway cuts power at DASH_FAILSAFE_MS (500 ms)!
  setupNominalCalibration(true);
  velocityPWM = 150;
  runInit();
  setPatternADC("................");
  int dashFailsafeSteps = 0;
  for (int k = 0; k < 1000 && isRunning; k++) {
    stepControlLoop();
    dashFailsafeSteps++;
  }
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0 &&
        dashFailsafeSteps < 750,
        "MODE_DASH_STRAIGHT cuts off cleanly at DASH_FAILSAFE_MS (~500 ms, not 1200 ms runaway)");

  // Failsafe test 2: Off-track single-direction pivot cuts power at PIVOT_FAILSAFE_MS (500 ms)!
  setupNominalCalibration(true);
  velocityPWM = 150;
  runInit();
  warmUpLaunchRamp();
  setPatternADC(".............##.");
  for (int k = 0; k < 5; k++) stepControlLoop();
  setPatternADC("................");
  int pivotFailsafeSteps = 0;
  for (int k = 0; k < 1200 && isRunning; k++) {
    stepControlLoop();
    pivotFailsafeSteps++;
  }
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0 &&
        pivotFailsafeSteps < 750,
        "Off-track pivot cuts off cleanly at PIVOT_FAILSAFE_MS (~500 ms, prevents multi-rev backward relock)");

  // Failsafe test 3: Dark off-track surface with 13 dark sensors (previously bypassed >=15!) cuts at INTERSECTION_FAILSAFE_MS (450 ms)!
  setupNominalCalibration(true);
  velocityPWM = 150;
  runInit();
  setPatternADC(".#############..");  // 13 dark sensors -> MODE_INTERSECTION
  int darkFailsafeSteps = 0;
  for (int k = 0; k < 900 && isRunning; k++) {
    stepControlLoop();
    darkFailsafeSteps++;
  }
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0 &&
        darkFailsafeSteps < 700,
        "13-sensor dark off-track floor triggers INTERSECTION_FAILSAFE_MS (~450 ms) cutoff");

  // Failsafe test 4: Full 16-sensor all-black cuts at INTERSECTION_FAILSAFE_MS (450 ms)!
  setupNominalCalibration(true);
  velocityPWM = 150;
  runInit();
  setPatternADC("################");
  for (int k = 0; k < 900 && isRunning; k++) {
    stepControlLoop();
  }
  CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0,
        "All-black off-track surface triggers INTERSECTION_FAILSAFE_MS cutoff");

  // Failsafe test 5: Periodic 1-frame dust/noise specks during MODE_DASH_STRAIGHT MUST NOT reset DASH_FAILSAFE_MS!
  {
    setupNominalCalibration(true);
    velocityPWM = 150;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("......####......");
    for (int k = 0; k < 10; k++) stepControlLoop();
    int noisyDashSteps = 0;
    for (int k = 0; k < 1000 && isRunning; k++) {
      if (k > 0 && (k % 200 == 0)) setPatternADC("#...............");  // 1-frame outer speck (rejected!)
      else setPatternADC("................");
      stepControlLoop();
      noisyDashSteps++;
    }
    CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0 && noisyDashSteps < 750,
          "Periodic 1-frame dust specks cannot defeat DASH_FAILSAFE_MS (~500 ms)");
  }

  // Failsafe test 6: Periodic 1-frame dust/noise specks during MODE_TURN_LEFT MUST NOT reset PIVOT_FAILSAFE_MS!
  {
    setupNominalCalibration(true);
    velocityPWM = 150;
    runInit();
    warmUpLaunchRamp();
    setPatternADC("##..............");
    for (int k = 0; k < 5; k++) stepControlLoop();
    int noisyPivotSteps = 0;
    for (int k = 0; k < 1000 && isRunning; k++) {
      if (k > 0 && (k % 200 == 0)) setPatternADC(".......#........");  // 1-frame speck (rejected!)
      else setPatternADC("................");
      stepControlLoop();
      noisyPivotSteps++;
    }
    CHECK(!isRunning && !TestBoard::motorDriverEnabled && outputPWMImp == 0 && noisyPivotSteps < 750,
          "Periodic 1-frame dust specks cannot defeat PIVOT_FAILSAFE_MS (~500 ms)");
  }

  // ADC stuck fault -> immediate motor cutoff
  setupNominalCalibration(true);
  velocityPWM = 150;
  runInit();
  TestBoard::adcStuck = true;
  stepControlLoop();
  CHECK(sensorReadFault && !isRunning && !TestBoard::motorDriverEnabled,
        "Stuck ADC hardware fault triggers immediate motor cutoff");

  // Prevacuum t=1000ms boundary EMI glitch & late-prevacuum STOP tests:
  // 1) A brief 10ms HIGH EMI glitch straddling t=1000ms must NOT lock out the robot;
  //    impeller must stay clamped <= IMPELLER_PWM and robot must launch cleanly into RUN.
  {
    setupNominalCalibration(true);
    velocityPWM = BASE_VELOCITY_PWM;
    static bool launchedAfterGlitch = false;
    static bool impellerExceededLimit = false;
    launchedAfterGlitch = false;
    impellerExceededLimit = false;

    TestBoard::setMebstartActive(false);  // 5V idle
    TestBoard::stopAtUs = 3000000ULL;
    TestBoard::pollAdvanceUs = 100;
    TestBoard::clockPollHook = []() {
      const uint64_t ms = TestBoard::nowUs / 1000ULL;
      setPatternADC(".......##.......");
      if (OCR2A > IMPELLER_PWM) impellerExceededLimit = true;
      // 0..80ms: idle -> ARMED at ~50ms
      if (ms < 80) { TestBoard::setMebstartActive(false); return; }
      // 80..1135ms: START LOW -> confirms at ~140ms -> prevacuum ends at ~1140ms
      // Inject 10ms HIGH EMI glitch at 1135..1145ms straddling the exact 1000ms boundary!
      if (ms >= 1135 && ms < 1145) { TestBoard::setMebstartActive(false); return; }
      if (ms < 1400) {
        TestBoard::setMebstartActive(true);
        if (ms > 1250 && isRunning && TestBoard::motorDriverEnabled && OCR2A == IMPELLER_PWM) {
          launchedAfterGlitch = true;
        }
        return;
      }
      throw SimStopException{};
    };
    try { run(); } catch (const SimStopException &) {}
    TestBoard::clockPollHook = 0;
    CHECK(launchedAfterGlitch && !impellerExceededLimit,
          "Brief 10ms EMI glitch at prevacuum t=1000ms rejected without lockout or impeller over-PWM");
  }

  // 2) Real STOP pressed in the final 40ms of prevacuum (<80ms before t=1000ms):
  //    must NOT launch into RUN AND must cancel cleanly back to ARMED (NOT permanent lockout!).
  {
    setupNominalCalibration(true);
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
      setPatternADC(".......##.......");
      if (ms < 80) { TestBoard::setMebstartActive(false); return; }
      // Start #1 at 80ms -> confirms ~140ms -> prevacuum ends ~1140ms
      if (ms < 1100) { TestBoard::setMebstartActive(true); return; }
      // Real STOP at 1100ms (40ms before prevacuum end!) held HIGH until 1400ms
      if (ms < 1400) {
        TestBoard::setMebstartActive(false);
        if (isRunning) launchedDuringLateStop = true;
        if (ms > 1250 && !TestBoard::motorDriverEnabled && OCR2A == 0) sawLateCancel = true;
        return;
      }
      // Start #2 at 1400ms -> should arm/prevacuum/RUN cleanly (proving NOT locked out!)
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
          "Late prevacuum STOP (<80ms left) cancels back to ARMED without RUN launch or permanent lockout");
  }
}

// ============================================================================
// SUITE 4: FULL CLOSED-LOOP 2D KINEMATIC PHYSICS SIMULATION OF PIST 1!
// ============================================================================
struct Pt { double x, y; };
struct Seg { double x1, y1, x2, y2; };

static double distPointToSeg(double px, double py, const Seg &s) {
  const double dx = s.x2 - s.x1;
  const double dy = s.y2 - s.y1;
  const double len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return hypot(px - s.x1, py - s.y1);
  double t = ((px - s.x1) * dx + (py - s.y1) * dy) / len2;
  if (t < 0.0) t = 0.0;
  else if (t > 1.0) t = 1.0;
  return hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
}

// Evaluate sensor reflectance at (px, py) across all black track segments (width = 20 mm)
static uint8_t sampleTrackOriented(double px, double py, const std::vector<Seg> &segs,
                                   uint8_t bgOriented, uint8_t lineOriented) {
  double dmin = 1e9;
  for (size_t i = 0; i < segs.size(); i++) {
    const double d = distPointToSeg(px, py, segs[i]);
    if (d < dmin) dmin = d;
  }
  // 20 mm line => half-width 10 mm; smooth QRE1113 spatial rolloff (sigma ~ 3.5 mm)
  const double edge = dmin - 10.0;
  double cover = 0.0;
  if (edge <= -3.5) cover = 1.0;
  else if (edge >= 3.5) cover = 0.0;
  else cover = 0.5 - (edge / 7.0);
  return (uint8_t)(bgOriented + cover * (double)(lineOriented - bgOriented));
}

struct SimResult {
  bool reachedGoal;
  bool stayedRunning;
  double minDistToGoal;
  double maxCrossTrackErr;
  double timeSec;
  int pivotFrames;
  int dashFrames;
  int interFrames;
};

static SimResult runClosedLoopTrackSim(const std::vector<Seg> &segs,
                                       double startX, double startY, double startHeadingRad,
                                       double goalX, double goalY,
                                       int pwm, uint8_t bgO, uint8_t lineO,
                                       double maxSimSec = 4.0) {
  setupNominalCalibration(true);
  velocityPWM = pwm;
  runInit();
  // Fast-forward launch ramp only slightly? No, test real launch ramp too!
  // Actually place robot 40 mm before start features so ramp completes naturally.

  // ATLAS 1.4.3 physical parameters (from atlasSpecs.ts)
  const double wheelbase = 115.0;     // mm
  const double sensorFwd = 105.0;     // mm in front of rear axle
  const double sensorPitch = 8.0;     // mm between sensors (S0=-60..S15=+60 mm)
  const double vmaxAt250 = 2800.0;    // mm/s (~2.8 m/s at 250 PWM on 2S LiPo)
  const double motorTau = 0.022;      // 22 ms electromechanical time constant
  const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;

  double x = startX, y = startY, th = startHeadingRad;
  double vL = 0.0, vR = 0.0;

  SimResult res = {false, true, 1e9, 0.0, 0.0, 0, 0, 0};

  const int maxSteps = (int)(maxSimSec / dt);
  for (int step = 0; step < maxSteps; step++) {
    // Compute 16 sensor world coordinates:
    // Sensor bar is perpendicular to heading; S0 = LEFT (+90 deg), S15 = RIGHT (-90 deg)
    // Wait: verify sign convention in ATLAS 1.4.3!
    // In ATLAS 1.4.3:
    //   error = pos - 7500;
    //   outputPWML = base + error * KP;  outputPWMR = base - error * KP;
    //   If line is at S15 (pos=15000, error=+7500): L > R -> robot turns RIGHT (clockwise)!
    //   Therefore S15 is on the RIGHT side of the robot, and S0 is on the LEFT side!
    const double cx = x + sensorFwd * cos(th);
    const double cy = y + sensorFwd * sin(th);
    // Unit vector pointing to the RIGHT of robot heading (th - pi/2): (sin(th), -cos(th))
    const double rx = sin(th);
    const double ry = -cos(th);

    for (int i = 0; i < TOTAL_SENSORS; i++) {
      const double lat = ((double)i - 7.5) * sensorPitch;  // S0=-60mm(left), S15=+60mm(right)
      const double sx = cx + lat * rx;
      const double sy = cy + lat * ry;
      const uint8_t oriented = sampleTrackOriented(sx, sy, segs, bgO, lineO);
      TestBoard::adcRaw[i] = (uint8_t)(255 - oriented);
    }

    TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
    currentTime = millis();
    elapsedTime = currentTime - startTime;
    updatePeriod();

    if (!isRunning) {
      res.stayedRunning = false;
      break;
    }

    if (trackState.mode == MODE_TURN_LEFT || trackState.mode == MODE_TURN_RIGHT) res.pivotFrames++;
    if (trackState.mode == MODE_DASH_STRAIGHT) res.dashFrames++;
    if (trackState.mode == MODE_INTERSECTION) res.interFrames++;

    // Motor response (first-order lag)
    const double targetVL = ((double)outputPWML / 250.0) * vmaxAt250;
    const double targetVR = ((double)outputPWMR / 250.0) * vmaxAt250;
    const double alpha = dt / (motorTau + dt);
    vL += (targetVL - vL) * alpha;
    vR += (targetVR - vR) * alpha;

    // Differential drive kinematics:
    // vL > vR => clockwise turn => dtheta/dt = (vR - vL) / wheelbase
    const double v = 0.5 * (vL + vR);
    const double omega = (vR - vL) / wheelbase;
    x += v * cos(th) * dt;
    y += v * sin(th) * dt;
    th += omega * dt;

    // Check distance to goal (from sensor bar center or robot center)
    const double dg = hypot(cx - goalX, cy - goalY);
    if (dg < res.minDistToGoal) res.minDistToGoal = dg;
    if (dg < 35.0) {
      res.reachedGoal = true;
      res.timeSec = (step + 1) * dt;
      break;
    }
  }
  return res;
}

static void addPolyline(std::vector<Seg> &segs, const std::vector<Pt> &pts) {
  for (size_t i = 0; i + 1 < pts.size(); i++) {
    segs.push_back({pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y});
  }
}

static void addArc(std::vector<Seg> &segs, double cx, double cy, double r,
                   double a0, double a1, int steps = 20) {
  for (int i = 0; i < steps; i++) {
    const double t0 = a0 + (a1 - a0) * (double)i / steps;
    const double t1 = a0 + (a1 - a0) * (double)(i + 1) / steps;
    segs.push_back({cx + r * cos(t0), cy + r * sin(t0), cx + r * cos(t1), cy + r * sin(t1)});
  }
}

static void testPist1ClosedLoopPhysics();
static void testAdversarialFullLapAndEdgeCases();

static void testPist1ClosedLoopPhysics() {
  printf("--- Suite 4: Closed-Loop 2D Physics Simulation of Pist 1 Obstacles ---\n");
  const int testSpeeds[] = {80, 120, 160, 210, 250};

  // Scenario A: Smooth 90-deg Left Curve -> 3-Gap 56mm Dashed Line (Pist 1 upper right!)
  {
    std::vector<Seg> track;
    track.push_back({0, 0, 250, 0});
    addArc(track, 250, 150, 150, -M_PI / 2.0, 0.0, 24);
    track.push_back({400, 150, 400, 320});  // straight after curve
    // 3 white gaps of 56 mm separated by 90 mm black dashes!
    track.push_back({400, 376, 400, 466});
    track.push_back({400, 522, 400, 612});
    track.push_back({400, 668, 400, 900});

    for (int i = 0; i < 5; i++) {
      // Test under normal light, deep shadow (+65), AND harsh glare (58% contrast loss)
      SimResult rNorm = runClosedLoopTrackSim(track, 20, 0, 0.0, 400, 860, testSpeeds[i], 11, 211);
      CHECK(rNorm.reachedGoal && rNorm.dashFrames > 0, "Pist1 Curve->3x56mm Dashes (normal light) completed");
      if (!rNorm.reachedGoal) {
        printf("  [Diag] Dash PWM=%d failed minGoal=%.1fmm dash=%d pivot=%d\n",
               testSpeeds[i], rNorm.minDistToGoal, rNorm.dashFrames, rNorm.pivotFrames);
      }
    }
    SimResult rShadow = runClosedLoopTrackSim(track, 20, 0, 0.0, 400, 860, 210, 76, 250);
    CHECK(rShadow.reachedGoal, "Pist1 Curve->3x56mm Dashes at 210 PWM in DEEP SHADOW completed");
    SimResult rGlare = runClosedLoopTrackSim(track, 20, 0, 0.0, 400, 860, 210, 11, 95);
    CHECK(rGlare.reachedGoal, "Pist1 Curve->3x56mm Dashes at 210 PWM under HARSH GLARE completed");

    // Field-realistic adversarial dashed-line test: VERY SHORT straight (70 mm) after 90-deg curve,
    // WIDE 5-sensor optical footprint (28 mm apparent width), 6% motor skew, across 80/100/150/210 PWM!
    std::vector<Seg> shortDashTrack;
    shortDashTrack.push_back({0, 0, 200, 0});
    addArc(shortDashTrack, 200, 140, 140, -M_PI / 2.0, 0.0, 24);
    shortDashTrack.push_back({340, 140, 340, 210});  // ONLY 70 mm straight before 1st gap!
    shortDashTrack.push_back({340, 266, 340, 346});  // 80 mm dash #2
    shortDashTrack.push_back({340, 402, 340, 482});  // 80 mm dash #3
    shortDashTrack.push_back({340, 538, 340, 760});
    const int dashFieldSpeeds[] = {80, 100, 150, 210};
    for (int di = 0; di < 4; di++) {
      setupNominalCalibration(true);
      velocityPWM = dashFieldSpeeds[di];
      runInit();
      double x = 20.0, y = 0.0, th = 0.0, vL = 0.0, vR = 0.0;
      const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;
      int pivotFrames = 0, dashFrames = 0;
      bool reached = false;
      for (int step = 0; step < (int)(4.5 / dt); step++) {
        const double cx = x + 105.0 * cos(th), cy = y + 105.0 * sin(th);
        const double rx = sin(th), ry = -cos(th);
        for (int s = 0; s < TOTAL_SENSORS; s++) {
          const double lat = ((double)s - 7.5) * 8.0;
          // Wide real-world QRE1113 optical blur (halfWidth=14mm -> lights 4-5 sensors!)
          double dmin = 1e9;
          for (size_t k = 0; k < shortDashTrack.size(); k++) {
            const double d = distPointToSeg(cx + lat * rx, cy + lat * ry, shortDashTrack[k]);
            if (d < dmin) dmin = d;
          }
          const double edge = dmin - 14.0;
          const double cov = (edge <= -4.0) ? 1.0 : (edge >= 4.0 ? 0.0 : 0.5 - edge / 8.0);
          const uint8_t o = (uint8_t)(11.0 + cov * 200.0);
          TestBoard::adcRaw[s] = (uint8_t)(255 - o);
        }
        TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
        currentTime = millis(); elapsedTime = currentTime - startTime;
        updatePeriod();
        if (!isRunning) break;
        if (trackState.mode == MODE_TURN_LEFT || trackState.mode == MODE_TURN_RIGHT) pivotFrames++;
        if (trackState.mode == MODE_DASH_STRAIGHT) dashFrames++;
        const double tVL = ((double)outputPWML / 250.0) * 2800.0 * 0.94;  // 6% motor skew!
        const double tVR = ((double)outputPWMR / 250.0) * 2800.0;
        const double alpha = dt / (0.022 + dt);
        vL += (tVL - vL) * alpha; vR += (tVR - vR) * alpha;
        x += 0.5 * (vL + vR) * cos(th) * dt;
        y += 0.5 * (vL + vR) * sin(th) * dt;
        th += ((vR - vL) / 115.0) * dt;
        if (hypot(cx - 340.0, cy - 720.0) < 40.0) { reached = true; break; }
      }
      CHECK(reached && dashFrames > 0 && pivotFrames == 0,
            "Field-realistic 70mm curve-exit + 5-sensor wide line + 6% skew passes 3x56mm dashes with ZERO pivot/U-turn!");
    }
  }

  // Scenario B: Green-circled Problem Corner (60-deg diagonal -> short horizontal -> 90-deg RIGHT -> 90-deg LEFT!)
  {
    std::vector<Seg> track;
    addPolyline(track, {
      {0, 0},
      {280, 0},          // incoming straight
      {420, -240},       // 60-deg diagonal
      {640, -240},       // short horizontal (220 mm)
      {640, -560},       // SHARP 90-deg RIGHT corner!
      {940, -560}        // SHARP 90-deg LEFT corner!
    });
    for (int i = 0; i < 5; i++) {
      SimResult r = runClosedLoopTrackSim(track, 20, 0, 0.0, 900, -560, testSpeeds[i], 11, 211, 5.0);
      CHECK(r.reachedGoal, "Pist1 Green-Circled 90-deg RIGHT + 90-deg LEFT section completed");
      if (!r.reachedGoal) {
        printf("  [Diag] ProblemCorner PWM=%d failed minGoal=%.1fmm pivot=%d inter=%d\n",
               testSpeeds[i], r.minDistToGoal, r.pivotFrames, r.interFrames);
      }
    }
  }

  // Scenario C: 3-Tooth 90-deg Zigzag (Pist 1 left side!)
  {
    std::vector<Seg> track;
    addPolyline(track, {
      {0, 0},
      {250, 0},
      {450, 200},    // 45 deg
      {650, 0},      // 90 deg right tooth #1
      {850, 200},    // 90 deg left tooth #2
      {1050, 0},     // 90 deg right tooth #3
      {1300, 0}
    });
    for (int i = 0; i < 5; i++) {
      SimResult r = runClosedLoopTrackSim(track, 20, 0, 0.0, 1260, 0, testSpeeds[i], 11, 211, 5.0);
      CHECK(r.reachedGoal, "Pist1 3-tooth 90-deg Zigzag completed");
      if (!r.reachedGoal) {
        printf("  [Diag] Zigzag PWM=%d failed minGoal=%.1fmm pivot=%d\n",
               testSpeeds[i], r.minDistToGoal, r.pivotFrames);
      }
    }
  }

  // Scenario D: Square 90-deg Loop + Dual + Intersection (Pist 1 bottom-right loop!)
  // Enters going +X -> crosses + intersection -> 90° left (+Y) -> 90° left (-X) ->
  // 90° left (-Y) -> crosses SAME + intersection going -Y -> straight down -> 90° left (+X)!
  {
    std::vector<Seg> track;
    addPolyline(track, {
      {0, 0},
      {600, 0},       // crosses vertical loop leg at x=300!
      {600, 320},     // 90-deg LEFT #1
      {300, 320},     // 90-deg LEFT #2
      {300, -350},    // 90-deg LEFT #3 -> crosses horizontal leg at (300, 0) going -Y!
      {650, -350}     // 90-deg LEFT #4 -> exit straight!
    });
    for (int i = 0; i < 5; i++) {
      SimResult r = runClosedLoopTrackSim(track, 20, 0, 0.0, 610, -350, testSpeeds[i], 11, 211, 6.0);
      CHECK(r.reachedGoal && r.interFrames > 0, "Pist1 Square Loop + Dual + Intersection completed");
      if (!r.reachedGoal) {
        printf("  [Diag] SquareLoop PWM=%d failed minGoal=%.1fmm pivot=%d inter=%d\n",
               testSpeeds[i], r.minDistToGoal, r.pivotFrames, r.interFrames);
      }
    }
  }

  // Scenario E: Rounded Loop + Dual + Intersection (Pist 1 middle-left loop!)
  {
    std::vector<Seg> track;
    track.push_back({0, 0, 500, 0});
    addArc(track, 500, 120, 120, -M_PI / 2.0, 0.0, 20);
    track.push_back({620, 120, 620, 220});
    addArc(track, 500, 220, 120, 0.0, M_PI / 2.0, 20);
    track.push_back({500, 340, 420, 340});
    addArc(track, 420, 220, 120, M_PI / 2.0, M_PI, 20);
    track.push_back({300, 220, 300, -350});  // crosses horizontal leg at (300, 0) going -Y!
    for (int i = 0; i < 5; i++) {
      SimResult r = runClosedLoopTrackSim(track, 20, 0, 0.0, 300, -310, testSpeeds[i], 11, 211, 6.0);
      CHECK(r.reachedGoal && r.interFrames > 0, "Pist1 Rounded Loop + Dual + Intersection completed");
      if (!r.reachedGoal) {
        printf("  [Diag] RoundLoop PWM=%d failed minGoal=%.1fmm pivot=%d inter=%d\n",
               testSpeeds[i], r.minDistToGoal, r.pivotFrames, r.interFrames);
      }
    }
  }
}

// ============================================================================
// SUITE 5: FULL 360-DEGREE CONTINUOUS PIST 1 LAP + ADVERSARIAL PERTURBATIONS
// ============================================================================
static std::vector<Seg> buildFullPist1Track() {
  std::vector<Seg> t;
  // 1) Start straight up on right edge
  t.push_back({1800, 380, 1800, 1300});
  // 2) Smooth 90-deg left -> straight -> 180-deg right U -> straight -> 90-deg left
  addArc(t, 1650, 1300, 150, 0.0, M_PI / 2.0, 20);
  t.push_back({1650, 1450, 1300, 1450});
  addArc(t, 1300, 1600, 150, -M_PI / 2.0, -3.0 * M_PI / 2.0, 30);
  t.push_back({1300, 1750, 1650, 1750});
  addArc(t, 1650, 1900, 150, -M_PI / 2.0, 0.0, 20);
  t.push_back({1800, 1900, 1800, 2040});
  // 3) 3-gap 56 mm dashed straight
  t.push_back({1800, 2096, 1800, 2186});
  t.push_back({1800, 2242, 1800, 2332});
  t.push_back({1800, 2388, 1800, 2450});
  // 4) Top-right curve -> diagonal -> short horizontal -> green-circled 90-deg RIGHT -> top-left 90s
  addArc(t, 1650, 2450, 150, 0.0, M_PI / 2.0, 20);
  addPolyline(t, {
    {1650, 2600}, {1450, 2600}, {1220, 2220}, {940, 2220},
    {940, 2600}, {200, 2600}, {200, 2420},
    // 5) 3-tooth 90-deg zigzag on left edge
    {480, 2140}, {200, 1860}, {480, 1580}, {200, 1300},
    {200, 1080}, {800, 1080}
  });
  // 6) Rounded loop + dual + intersection at (600, 1080)
  addArc(t, 800, 1200, 120, -M_PI / 2.0, 0.0, 18);
  t.push_back({920, 1200, 920, 1320});
  addArc(t, 800, 1320, 120, 0.0, M_PI / 2.0, 18);
  t.push_back({800, 1440, 720, 1440});
  addArc(t, 720, 1320, 120, M_PI / 2.0, M_PI, 18);
  t.push_back({600, 1320, 600, 620});
  // 7) Bottom-left 180-deg hairpin
  addArc(t, 470, 620, 130, 0.0, -M_PI / 2.0, 18);
  t.push_back({470, 490, 330, 490});
  addArc(t, 330, 360, 130, M_PI / 2.0, 3.0 * M_PI / 2.0, 30);
  // 8) Step-up + Square 90-deg loop + dual + intersection at (1150, 640)
  addPolyline(t, {
    {330, 230}, {900, 230}, {900, 640}, {1480, 640},
    {1480, 960}, {1150, 960}, {1150, 230}, {1650, 230}
  });
  // 9) Return arc to START
  addArc(t, 1650, 380, 150, -M_PI / 2.0, 0.0, 20);
  return t;
}

struct FullLapResult {
  bool completed;
  int checkpointsHit;
  int totalCheckpoints;
  double lapSec;
  int pivotFrames;
  int dashFrames;
  int interFrames;
  double lastX, lastY;
};

static FullLapResult runFullPist1Lap(int pwm, bool dynamicLighting, bool motorAsymmetry, bool whiteLineMode) {
  const std::vector<Seg> track = buildFullPist1Track();
  // Ordered waypoints all around Pist 1 (must hit EVERY single one in order!)
  const std::vector<Pt> waypoints = {
    {1800, 1100},  // 0: start straight
    {1300, 1750},  // 1: after 180-deg right U
    {1800, 2430},  // 2: AFTER 3-gap dashed line!
    {940,  2450},  // 3: AFTER green-circled 90-deg RIGHT corner!
    {200,  2500},  // 4: top-left 90-deg corners
    {200,  1860},  // 5: mid-zigzag
    {200,  1200},  // 6: after zigzag
    {920,  1260},  // 7: inside rounded loop (crossed + #1 straight!)
    {600,  800},   // 8: exited rounded loop (crossed + #1 vertically!)
    {330,  230},   // 9: after bottom-left hairpin
    {1480, 800},   // 10: inside square loop (crossed + #2 straight!)
    {1150, 400},   // 11: exited square loop (crossed + #2 vertically!)
    {1800, 500}    // 12: crossed START/FINISH line!
  };

  setupNominalCalibration(!whiteLineMode);
  velocityPWM = pwm;
  runInit();

  const double wheelbase = 115.0;
  const double sensorFwd = 105.0;
  const double sensorPitch = 8.0;
  const double vmaxAt250 = 2800.0;
  const double motorTau = 0.022;
  const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;

  // Start slightly off-center (+8 mm, +4 deg yaw) to prove robustness!
  double x = 1808.0, y = 400.0, th = M_PI / 2.0 + (4.0 * M_PI / 180.0);
  double vL = 0.0, vR = 0.0;
  int wpIdx = 0;

  FullLapResult res = {false, 0, (int)waypoints.size(), 0.0, 0, 0, 0, x, y};
  const int maxSteps = (int)(25.0 / dt);

  for (int step = 0; step < maxSteps; step++) {
    const double tSec = step * dt;
    const double cx = x + sensorFwd * cos(th);
    const double cy = y + sensorFwd * sin(th);
    const double rx = sin(th);
    const double ry = -cos(th);

    // Mid-lap changing arena lighting (shadow zone, spotlight glare zone, 100 Hz flicker!)
    uint8_t bgO = 11, lineO = 211;
    if (dynamicLighting) {
      const double flicker = 8.0 * sin(2.0 * M_PI * 100.0 * tSec);
      if (cy > 1700.0) {
        // Upper half of gym: deep shadow (+55 background shift)
        bgO = (uint8_t)(66.0 + flicker);
        lineO = 246;
      } else if (cx < 900.0 && cy < 1500.0) {
        // Lower-left zone: overhead spotlight glare (contrast drops from 200 to 90!)
        bgO = (uint8_t)(12.0 + (flicker > 0 ? flicker : 0));
        lineO = 104;
      } else {
        bgO = (uint8_t)(15.0 + (flicker > 0 ? flicker : 0));
        lineO = 205;
      }
    }

    for (int i = 0; i < TOTAL_SENSORS; i++) {
      const double lat = ((double)i - 7.5) * sensorPitch;
      const double sx = cx + lat * rx;
      const double sy = cy + lat * ry;
      int oriented = sampleTrackOriented(sx, sy, track, bgO, lineO);
      // Slight per-sensor gain mismatch in dynamicLighting mode
      if (dynamicLighting) {
        oriented += ((i % 3) - 1) * 4;
        if (oriented < 0) oriented = 0;
        if (oriented > 255) oriented = 255;
      }
      TestBoard::adcRaw[i] = invertSensorReads ? (uint8_t)(255 - oriented) : (uint8_t)oriented;
    }

    TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
    currentTime = millis();
    elapsedTime = currentTime - startTime;
    updatePeriod();

    if (!isRunning) break;

    if (trackState.mode == MODE_TURN_LEFT || trackState.mode == MODE_TURN_RIGHT) res.pivotFrames++;
    if (trackState.mode == MODE_DASH_STRAIGHT) res.dashFrames++;
    if (trackState.mode == MODE_INTERSECTION) res.interFrames++;

    const double gainL = motorAsymmetry ? 0.94 : 1.00;  // 6% real-world left motor weakness
    const double gainR = 1.00;
    const double targetVL = ((double)outputPWML / 250.0) * vmaxAt250 * gainL;
    const double targetVR = ((double)outputPWMR / 250.0) * vmaxAt250 * gainR;
    const double alpha = dt / (motorTau + dt);
    vL += (targetVL - vL) * alpha;
    vR += (targetVR - vR) * alpha;

    const double v = 0.5 * (vL + vR);
    const double omega = (vR - vL) / wheelbase;
    x += v * cos(th) * dt;
    y += v * sin(th) * dt;
    th += omega * dt;
    res.lastX = cx;
    res.lastY = cy;

    if (hypot(cx - waypoints[wpIdx].x, cy - waypoints[wpIdx].y) < 85.0) {
      wpIdx++;
      res.checkpointsHit = wpIdx;
      if (wpIdx == (int)waypoints.size()) {
        res.completed = true;
        res.lapSec = tSec;
        break;
      }
    }
  }
  return res;
}

static void testAdversarialFullLapAndEdgeCases() {
  printf("--- Suite 5: Full 360-Deg Pist 1 Lap & Adversarial Edge Cases ---\n");

  const int lapSpeeds[] = {80, 120, 160, 210, 230, 250};
  for (int i = 0; i < 6; i++) {
    const FullLapResult r = runFullPist1Lap(lapSpeeds[i], false, false, false);
    printf("  [Pist1 Lap PWM=%3d] completed=%d wp=%d/%d time=%.2fs pivot=%d dash=%d inter=%d\n",
           lapSpeeds[i], r.completed ? 1 : 0, r.checkpointsHit, r.totalCheckpoints,
           r.lapSec, r.pivotFrames, r.dashFrames, r.interFrames);
    CHECK(r.completed, "Full 360-deg Pist 1 lap completed cleanly without missing any checkpoint");
  }

  // Adversarial combo: 210 PWM + mid-lap dynamic shadow/glare/100Hz flicker + 6% motor asymmetry!
  {
    const FullLapResult rAdv = runFullPist1Lap(210, true, true, false);
    printf("  [Pist1 ADVERSARIAL PWM=210 (shadow+glare+flicker+6%% motor skew)] completed=%d wp=%d/%d time=%.2fs\n",
           rAdv.completed ? 1 : 0, rAdv.checkpointsHit, rAdv.totalCheckpoints, rAdv.lapSec);
    CHECK(rAdv.completed, "Full Pist 1 lap at 210 PWM under shadow+glare+100Hz flicker+motor skew completed!");
  }

  // Wide real-world QRE1113 footprint (4-5 sensors lit on every 20 mm line!) + 6% motor skew full Pist 1 lap!
  {
    const std::vector<Seg> track = buildFullPist1Track();
    const std::vector<Pt> waypoints = {
      {1800, 1100}, {1300, 1750}, {1800, 2430}, {940, 2450}, {200, 2500},
      {200, 1860}, {200, 1200}, {920, 1260}, {600, 800}, {330, 230},
      {1480, 800}, {1150, 400}, {1800, 500}
    };
    const int wideSpeeds[] = {100, 150, 210};
    for (int wi = 0; wi < 3; wi++) {
      setupNominalCalibration(true);
      velocityPWM = wideSpeeds[wi];
      runInit();
      double x = 1808.0, y = 400.0, th = M_PI / 2.0 + (4.0 * M_PI / 180.0);
      double vL = 0.0, vR = 0.0;
      const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;
      int wpIdx = 0;
      bool done = false;
      double lapSec = 0.0;
      for (int step = 0; step < (int)(20.0 / dt); step++) {
        const double cx = x + 105.0 * cos(th), cy = y + 105.0 * sin(th);
        const double rx = sin(th), ry = -cos(th);
        for (int s = 0; s < TOTAL_SENSORS; s++) {
          const double lat = ((double)s - 7.5) * 8.0;
          double dmin = 1e9;
          for (size_t k = 0; k < track.size(); k++) {
            const double d = distPointToSeg(cx + lat * rx, cy + lat * ry, track[k]);
            if (d < dmin) dmin = d;
          }
          // Wide 4-5 sensor optical footprint (halfWidth=13.5mm)
          const double edge = dmin - 13.5;
          const double cov = (edge <= -4.0) ? 1.0 : (edge >= 4.0 ? 0.0 : 0.5 - edge / 8.0);
          const uint8_t o = (uint8_t)(11.0 + cov * 200.0);
          TestBoard::adcRaw[s] = (uint8_t)(255 - o);
        }
        TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
        currentTime = millis(); elapsedTime = currentTime - startTime;
        updatePeriod();
        if (!isRunning) break;
        const double tVL = ((double)outputPWML / 250.0) * 2800.0 * 0.94;
        const double tVR = ((double)outputPWMR / 250.0) * 2800.0;
        const double alpha = dt / (0.022 + dt);
        vL += (tVL - vL) * alpha; vR += (tVR - vR) * alpha;
        x += 0.5 * (vL + vR) * cos(th) * dt;
        y += 0.5 * (vL + vR) * sin(th) * dt;
        th += ((vR - vL) / 115.0) * dt;
        if (hypot(cx - waypoints[wpIdx].x, cy - waypoints[wpIdx].y) < 85.0) {
          wpIdx++;
          if (wpIdx == (int)waypoints.size()) { done = true; lapSec = step * dt; break; }
        }
      }
      printf("  [Pist1 WIDE 5-SENSOR + 6%% skew PWM=%3d] completed=%d wp=%d/%d time=%.2fs\n",
             wideSpeeds[wi], done ? 1 : 0, wpIdx, (int)waypoints.size(), lapSec);
      CHECK(done, "Full Pist 1 lap with wide 4-5 sensor real optical footprint + 6% skew completed cleanly!");
    }
  }

  // White-line mode (SW1) full Pist 1 lap at 210 PWM!
  {
    const FullLapResult rW = runFullPist1Lap(210, true, false, true);
    printf("  [Pist1 WHITE-LINE SW1 PWM=210] completed=%d wp=%d/%d time=%.2fs\n",
           rW.completed ? 1 : 0, rW.checkpointsHit, rW.totalCheckpoints, rW.lapSec);
    CHECK(rW.completed, "Full Pist 1 lap in SW1 white-line mode completed!");
  }

  // Clockwise (reverse direction!) full 360-deg Pist 1 lap at 150 & 210 PWM to prove 100% L/R symmetry!
  {
    const std::vector<Seg> track = buildFullPist1Track();
    const std::vector<Pt> cwWaypoints = {
      {1650, 230},   // 0: bottom-right curve entering clockwise
      {1150, 400},   // 1: entering square loop vertical leg UP
      {1480, 800},   // 2: inside square loop going DOWN
      {900,  400},   // 3: after square loop step-down
      {330,  490},   // 4: bottom-left hairpin
      {600,  800},   // 5: approaching rounded loop UP
      {920,  1260},  // 6: inside rounded loop
      {200,  1200},  // 7: entering zigzag
      {200,  1860},  // 8: mid-zigzag
      {200,  2500},  // 9: top-left 90-deg corners
      {940,  2450},  // 10: green-circled 90-deg corner (now LEFT!)
      {1800, 2430},  // 11: approaching 3-gap dashed line DOWN
      {1800, 1950},  // 12: AFTER 3-gap dashed line in reverse!
      {1300, 1500},  // 13: 180-deg U-turn
      {1800, 900}    // 14: back on start straight!
    };
    const int cwSpeeds[] = {150, 210};
    for (int si = 0; si < 2; si++) {
      setupNominalCalibration(true);
      velocityPWM = cwSpeeds[si];
      runInit();
      double x = 1800.0, y = 900.0, th = -M_PI / 2.0;  // heading DOWN (-Y, clockwise!)
      double vL = 0.0, vR = 0.0;
      const double dt = (double)CONTROL_LOOP_PERIOD_US * 1e-6;
      int wpIdx = 0;
      bool done = false;
      double lapSec = 0.0;
      for (int step = 0; step < (int)(20.0 / dt); step++) {
        const double cx = x + 105.0 * cos(th), cy = y + 105.0 * sin(th);
        const double rx = sin(th), ry = -cos(th);
        for (int i = 0; i < TOTAL_SENSORS; i++) {
          const double lat = ((double)i - 7.5) * 8.0;
          const uint8_t o = sampleTrackOriented(cx + lat * rx, cy + lat * ry, track, 11, 211);
          TestBoard::adcRaw[i] = (uint8_t)(255 - o);
        }
        TestBoard::nowUs += CONTROL_LOOP_PERIOD_US;
        currentTime = millis(); elapsedTime = currentTime - startTime;
        updatePeriod();
        if (!isRunning) break;
        const double tVL = ((double)outputPWML / 250.0) * 2800.0;
        const double tVR = ((double)outputPWMR / 250.0) * 2800.0;
        const double alpha = dt / (0.022 + dt);
        vL += (tVL - vL) * alpha; vR += (tVR - vR) * alpha;
        x += 0.5 * (vL + vR) * cos(th) * dt;
        y += 0.5 * (vL + vR) * sin(th) * dt;
        th += ((vR - vL) / 115.0) * dt;
        if (hypot(cx - cwWaypoints[wpIdx].x, cy - cwWaypoints[wpIdx].y) < 85.0) {
          wpIdx++;
          if (wpIdx == (int)cwWaypoints.size()) { done = true; lapSec = step * dt; break; }
        }
      }
      printf("  [Pist1 CLOCKWISE Lap PWM=%3d] completed=%d wp=%d/%d time=%.2fs\n",
             cwSpeeds[si], done ? 1 : 0, wpIdx, (int)cwWaypoints.size(), lapSec);
      CHECK(done, "Full 360-deg CLOCKWISE Pist 1 lap completed cleanly (100% L/R symmetry)");
    }
  }

  // Extreme Acute 60-deg and 45-deg V-Corners (sharper than Pist 1!)
  {
    std::vector<Seg> vTrack;
    addPolyline(vTrack, {
      {0, 0},
      {300, 0},
      {120, 200},   // extreme 48-deg acute hairpin LEFT!
      {420, 200},   // extreme 48-deg acute hairpin RIGHT!
      {650, 200}
    });
    const SimResult r150 = runClosedLoopTrackSim(vTrack, 20, 0, 0.0, 610, 200, 150, 11, 211, 6.0);
    const SimResult r210 = runClosedLoopTrackSim(vTrack, 20, 0, 0.0, 610, 200, 210, 11, 211, 6.0);
    printf("  [Extreme 48-deg Acute V-Hairpins] 150PWM=%d (%.2fs)  210PWM=%d (%.2fs)\n",
           r150.reachedGoal ? 1 : 0, r150.timeSec, r210.reachedGoal ? 1 : 0, r210.timeSec);
    CHECK(r150.reachedGoal && r210.reachedGoal, "Extreme 48-deg acute V-hairpins completed at 150 & 210 PWM");
  }

  // Tilted + Intersection (12-deg yaw approach right into perpendicular crossing at 100 & 210 PWM!)
  {
    std::vector<Seg> crossTrack;
    crossTrack.push_back({0, 0, 500, 0});        // main straight line
    crossTrack.push_back({220, -250, 220, 250}); // perpendicular + crossing bar at x=220
    const double yaw12 = 12.0 * M_PI / 180.0;
    const SimResult c100 = runClosedLoopTrackSim(crossTrack, 80, -8, yaw12, 460, 0, 100, 11, 211, 3.0);
    const SimResult c210 = runClosedLoopTrackSim(crossTrack, 80, -8, yaw12, 460, 0, 210, 11, 211, 3.0);
    printf("  [Tilted +12-deg + Intersection] 100PWM=%d (inter=%d)  210PWM=%d (inter=%d)\n",
           c100.reachedGoal ? 1 : 0, c100.interFrames, c210.reachedGoal ? 1 : 0, c210.interFrames);
    CHECK(c100.reachedGoal && c100.interFrames > 0 && c210.reachedGoal && c210.interFrames > 0,
          "12-deg tilted + intersection goes straight through without false 90-deg corner turn");
  }

  // 32-bit millis() & micros() unsigned wrap-around safety test
  {
    setupNominalCalibration(true);
    TestBoard::nowUs = 0xFFFFFF00ULL;  // right before 32-bit micros() wrap!
    velocityPWM = 150;
    runInit();
    setPatternADC(".......##.......");
    for (int k = 0; k < 25; k++) {
      stepControlLoop();
    }
    CHECK(isRunning && !sensorReadFault, "micros() 32-bit unsigned rollover handled with zero fault");
  }
}

int main() {
  testFastSweepingCalibration();
  testAmbientLightingResilience();
  testGeometryAndLogReplay();
  testMebstartAndSafety();
  testPist1ClosedLoopPhysics();
  testAdversarialFullLapAndEdgeCases();

  printf("\n========================================\n");
  printf("TOTAL: %d passed, %d failed\n", g_pass, g_fail);
  printf("========================================\n");
  return g_fail == 0 ? 0 : 1;
}
