/* Native-only regression of the real v4 firmware, no production hooks.
   From workspace root:
     g++ -std=c++11 -Wall -Wextra -pedantic -o atlas_safety_test.exe ATLAS_Takim/gpt-v4/tests/safety_test.cpp
   All times are injected model times; none are measured hardware timings.
*/
#define ATLAS_NO_DASH_MAIN
#include "dash_gap_test.cpp"

static void pattern(int first = -1, int last = -1) {
  for (int i = 0; i < TOTAL_SENSORS; ++i)
    TestBoard::adcRaw[i] = (i >= first && i <= last) ? 0 : 255;
}

static void fresh(int speed = 150) {
  sim::reset(0, 10);
  beginRun();
  velocityPWM = speed;
  velPWMDecrement = 0; // pure fixed-speed control tests, not start ramp
  pattern(7, 8);
}

// Unlike patternPeriod, this helper DOES NOT alter the last-sample timestamp.
static void tick(unsigned long ms, bool service = false) {
  assert((uint64_t)ms * 1000ULL >= TestBoard::nowUs);
  TestBoard::nowUs = (uint64_t)ms * 1000ULL;
  currentTime = ms;
  elapsedTime = ms - startTime;
  if (service) serviceRunControl(); else updatePeriod();
}

static void stopped() {
  assert(stopBrake_flag && !isRunning && !TestBoard::motorDriverEnabled);
  assert(outputPWML == 0 && outputPWMR == 0 && outputPWMImp == 0);
  assert(OCR1A == 0 && OCR1B == 0 && OCR2A == 0);
}

static void testStopRamp() {
  for (int rampMs = 20; rampMs <= 40; rampMs += 20) {
    fresh();
    velPWMDecrement = velocityPWM;
    for (int t = 2; t <= rampMs; ++t) tick(t);
    assert(outputPWML == rampMs && outputPWMR == rampMs);
    requestStop(false);
    int lastL = outputPWML, lastR = outputPWMR;
    for (int t = rampMs + 1; t <= rampMs + STOP_BRAKE_TIME_MS; ++t) {
      tick(t);
      assert(outputPWML >= 0 && outputPWML <= lastL);
      assert(outputPWMR >= 0 && outputPWMR <= lastR);
      lastL = outputPWML; lastR = outputPWMR;
    }
    stopped();
  }
  for (int sign = -1; sign <= 1; sign += 2) {
    fresh();
    outputPWML = sign * OFFLINE_SEARCH_PWM;
    outputPWMR = -outputPWML;
    writeControlOutputs();
    requestStop(false);
    stopped(); // pivot STOP must not command even one forward braking frame
  }
  puts("[S1] 20/40 PWM ramp stop monotonically reaches zero; both pivots stop immediately");
}

static void testEmergencyDebounceAndStalls() {
  fresh();
  tick(2, true);
  PINC &= ~_BV(PINC5); PIND &= ~_BV(PIND7);
  tick(3, true);
  stopped();

  fresh();
  PIND |= _BV(PIND4);
  for (unsigned long t = 2; t <= STOP_SIGNAL_CONFIRM_MS; ++t) tick(t, true);
  assert(!stopBrake_flag); // 79ms pulse is NOT a STOP
  PIND &= ~_BV(PIND4);
  tick(STOP_SIGNAL_CONFIRM_MS + 1, true);
  assert(!stopHighPending);
  PIND |= _BV(PIND4);
  const unsigned long edge = STOP_SIGNAL_CONFIRM_MS + 2;
  for (unsigned long t = edge; t < edge + STOP_SIGNAL_CONFIRM_MS; ++t) tick(t, true);
  assert(!stopBrake_flag); // glitch must not contribute to the new pulse
  tick(edge + STOP_SIGNAL_CONFIRM_MS, true);
  assert(stopBrake_flag && isRunning);
  for (unsigned long t = edge + STOP_SIGNAL_CONFIRM_MS + 1;
       t <= edge + STOP_SIGNAL_CONFIRM_MS + STOP_BRAKE_TIME_MS; ++t) tick(t, true);
  stopped();

  fresh();
  tick(2, true);
  tick(2 + CONTROL_STALL_STOP_US / 1000, true);
  stopped(); // scheduler deadline, no catch-up burst
  fresh();
  tick(2);
  tick(2 + CONTROL_STALL_STOP_US / 1000);
  stopped(); // independent sample deadline in direct control path
  puts("[S2] emergency inputs, STOP glitch/restart, exact stall deadlines");
}

static void stableUntil(unsigned long end) {
  for (unsigned long t = 2; t <= end; ++t) tick(t);
  assert(isRunning && straightConfidenceActive && !offlineEpisodeActive);
}

static void testDynamicBridges() {
  for (int speed = 200; speed <= 250; speed += 50) {
    fresh(speed);
    stableUntil(40);
    pattern(); tick(41);
    const unsigned long duration = speed == 200 ? 90 : 72;
    assert(offlineFastDash && offlineIsDash);
    assert(offlineBridgePWM == speed && getOfflineBridgeTimeMs() == duration);
    for (unsigned long t = 42; t <= 41 + duration; ++t) {
      tick(t);
      assert(outputPWML == speed && outputPWMR == speed);
    }
    tick(42 + duration);
    assert(outputPWML == -outputPWMR && abs(outputPWML) == OFFLINE_SEARCH_PWM);
    // Position 12500 is outside dash acceptance band, but valid in search.
    // At 250 PWM it must be accepted after 72ms, not the old fixed 120ms.
    pattern(12, 13);
    for (int i = 1; i <= OFFLINE_MIN_CONFIRM_LOOPS; ++i) tick(42 + duration + i);
    assert(!offlineEpisodeActive && lastOnLinePosition == 12500);
    assert(currentTime - 41 < 120);
  }
  fresh(250);
  tick(2); // insufficient straight history: conservative fallback
  pattern(); tick(3);
  assert(offlineIsDash && !offlineFastDash);
  assert(offlineBridgePWM == 160 && getOfflineBridgeTimeMs() == 113);
  for (unsigned long t = 4; t <= 116; ++t) {
    tick(t); assert(outputPWML == 160 && outputPWMR == 160);
  }
  tick(117);
  assert(outputPWML == -outputPWMR);
  puts("[S3] full 200/250 PWM bridges 90/72ms; fallback 160 PWM 113ms; dynamic search reacceptance");
}

static void testOfflineGates() {
  fresh(); stableUntil(40);
  pattern(); tick(41);
  const unsigned long loss = offlineStartTime;
  pattern(0, 15);
  for (unsigned long t = 42; t < loss + OFFLINE_FAILSAFE_MS; ++t) {
    tick(t);
    assert(offlineEpisodeActive && offlineStartTime == loss);
    assert(!intersectionPassActive && reacquireCount == 0);
  }
  tick(loss + OFFLINE_FAILSAFE_MS);
  stopped();

  fresh();
  intersectionArmed = false;
  intersectionRearmAfterTime = 0;
  pattern(14, 14); // narrow but implausible jump from accepted center
  for (unsigned long t = 2; t < 110; ++t) {
    tick(t);
    assert(offlineEpisodeActive && !intersectionArmed && !intersectionNormalLineTiming);
  }

  fresh(); stableUntil(40);
  pattern(); tick(41);
  for (unsigned long t = 42; t <= 61; ++t) {
    pattern(t % 2 ? 5 : 9, t % 2 ? 6 : 10);
    tick(t);
    assert(offlineEpisodeActive && reacquireCount == 1);
  }
  pattern(7, 8);
  for (int i = 1; i < OFFLINE_MIN_CONFIRM_LOOPS; ++i) {
    tick(61 + i); assert(offlineEpisodeActive);
  }
  tick(61 + OFFLINE_MIN_CONFIRM_LOOPS);
  assert(!offlineEpisodeActive && previousError == 0);

  for (int side = LEFT; side <= RIGHT; ++side) {
    fresh();
    hasLineHistory = false; // cold outer-only sighting, no dash context
    pattern(side == LEFT ? 0 : 15, side == LEFT ? 0 : 15);
    tick(2); tick(3);
    assert(offlineEpisodeActive && !offlineIsDash && offlineSearchSide == (bool)side);
    for (unsigned long t = 4; t <= 18; ++t) tick(t);
    assert(outputPWML == (side == LEFT ? -OFFLINE_SEARCH_PWM : OFFLINE_SEARCH_PWM));
    assert(outputPWMR == -outputPWML);
  }
  puts("[S4] wide offline timeout, rejected-narrow rearm, position consistency, both outer search hints");
}

static void testSensorsAndAdc() {
  fresh();
  for (int i = 0; i < 16; ++i) TestBoard::adcChannelConversions[i] = 0;
  TestBoard::adcConversionCount = TestBoard::adcDisabledConversions = 0;
  readRawSensors(); readRawSensors();
  assert(TestBoard::adcConversionCount == 64);
  for (int i = 0; i < 16; ++i) assert(TestBoard::adcChannelConversions[i] == 4);
  assert((ADCSRA & _BV(ADEN)) && TestBoard::adcDisabledConversions == 0);
  for (int i = 0; i < 16; ++i) {
    minSensorValues[i] = 100; maxSensorValues[i] = 100 + CAL_MIN_CONTRAST - 1;
  }
  getSensorThreshold(); pattern(0, 15);
  assert(!calibrationValid());
  getLinePosition();
  assert(!isOnLine && activeSensorsCount == 0);
  for (int i = 0; i < 16; ++i) assert(sensorValues[i] == 0);
  setupCalibration();
  pattern(0, 0); assert(getLinePosition() == 0 && isOnLine && activeSensorsCount == 1);
  pattern(15, 15); assert(getLinePosition() == 15000 && isOnLine && activeSensorsCount == 1);
  pattern(); getLinePosition(); assert(!isOnLine && activeSensorsCount == 0);

  fresh();
  TestBoard::adcConversionDelayUs = 13; // assumed, NOT physical measurement
  const uint64_t before = TestBoard::nowUs;
  readRawSensors();
  assert(TestBoard::nowUs - before == 32 * 13 && !sensorReadFault);
  TestBoard::adcConversionDelayUs = 0;
  TestBoard::adcStuck = true;
  tick(2);
  assert(sensorReadFault && !(ADCSRA & _BV(ADEN)));
  stopped();
  TestBoard::adcStuck = false;
  assert(!calibrationValid()); // sticky until explicit reinitialization
  sensorsInit(); assert(!sensorReadFault && calibrationValid());
  puts("[S5] enabled ADC/double reads, low contrast, valid endpoints, assumed ADC timing and stuck fault");
}

static void testSparsePatternAndRampLoss() {
  fresh(250);
  pattern(); TestBoard::adcRaw[1] = TestBoard::adcRaw[14] = 0;
  for (unsigned long t = 2; t <= 40; ++t) tick(t);
  assert(isOnLine && activeSensorsCount == 2 && lastOnLinePosition == 7500);
  assert(!straightConfidenceActive && !isNarrowLinePattern(6));
  pattern(); tick(41);
  assert(!offlineFastDash && offlineBridgePWM == 160 && getOfflineBridgeTimeMs() == 113);
  pattern(); TestBoard::adcRaw[1] = TestBoard::adcRaw[14] = 0;
  intersectionArmed = false;
  intersectionRearmAfterTime = 0;
  for (unsigned long t = 42; t <= 200; ++t) {
    tick(t);
    assert(offlineEpisodeActive && reacquireCount == 0 && !intersectionArmed);
  }
  // Also reject sparse patterns for rearm independently of offline gating.
  fresh();
  intersectionArmed = false;
  intersectionRearmAfterTime = 0;
  pattern(); TestBoard::adcRaw[1] = TestBoard::adcRaw[14] = 0;
  for (unsigned long t = 2; t <= 100; ++t) {
    tick(t); assert(!offlineEpisodeActive && !intersectionArmed);
  }

  fresh(); velPWMDecrement = velocityPWM;
  for (unsigned long t = 2; t <= 20; ++t) tick(t);
  const int before = outputPWML;
  pattern(); tick(21);
  assert(offlineBridgePWM == before);
  for (unsigned long t = 22; t <= 40; ++t) {
    tick(t); assert(outputPWML == before && outputPWMR == before);
  }
  puts("[S8] sparse two-wing patterns cannot earn fast confidence/reacquire/rearm; loss freezes pre-ramp PWM");
}

static void testClockRollover() {
  assert(sizeof(unsigned long) == 4); // this test targets Windows/AVR width
  // micros wraps about every 71 minutes, while millis has not wrapped yet.
  fresh();
  TestBoard::nowUs = 0xFFFFFFFFULL - 5000;
  currentTime = millis();
  startTime = currentTime;
  lastControlSampleUs = previousLooptime_us = micros();
  for (int i = 0; i < 20; ++i) {
    TestBoard::nowUs += 1000;
    serviceRunControl();
    assert(isRunning && !stopBrake_flag && controlDeltaUs == 1000);
  }
  // STOP debounce and braking continue across the independent millis wrap.
  fresh();
  TestBoard::nowUs = (0xFFFFFFFFULL - 40) * 1000ULL;
  currentTime = millis(); startTime = currentTime;
  lastControlSampleUs = previousLooptime_us = micros();
  PIND |= _BV(PIND4);
  for (int i = 0; i <= STOP_SIGNAL_CONFIRM_MS + STOP_BRAKE_TIME_MS; ++i) {
    TestBoard::nowUs += 1000;
    serviceRunControl();
    if (i < STOP_SIGNAL_CONFIRM_MS) assert(!stopBrake_flag);
    if (i == STOP_SIGNAL_CONFIRM_MS) assert(stopBrake_flag && isRunning);
  }
  stopped();
  puts("[S9] micros and millis rollover preserve sampling, debounce and braking deadlines");
}

struct TestExit {};
static int runScenario = 0;
static bool sawRun = false, sawVacuum = false, sawCancel = false;
static bool previousDriver = false;
static uint64_t vacuumStartUs = 0;
static unsigned int maxVacuumPulse = 0;

static void runClock() {
  // Poll-driven fake clock prevents firmware busy-waits from hanging the test.
  // Small increments also exercise the actual scheduler, rather than forcing
  // previousLooptime_us/lastControlSampleUs as state-only tests do.
  TestBoard::nowUs += 100;
  const uint64_t us = TestBoard::nowUs;
  assert(us < 5000000ULL); // bounded test watchdog, not a success exit
  if (TestBoard::motorDriverEnabled && !previousDriver) {
    vacuumStartUs = us;
    sawVacuum = true;
  }
  if (!TestBoard::motorDriverEnabled && previousDriver && !stopBrake_flag)
    sawCancel = true;
  previousDriver = TestBoard::motorDriverEnabled;
  bool high = us < 100000ULL;
  // A short START pulse must fail qualification before the sustained LOW.
  if (us >= 120000ULL && us < 140000ULL) high = true;
  if (runScenario == 1 && us >= 400000ULL && us < 650000ULL) high = true;
  if (runScenario == 2 && sawVacuum && us >= vacuumStartUs + 980000ULL) high = true;
  if (us >= (runScenario == 1 ? 2400000ULL : 1500000ULL)) high = true;
  if (high) PIND |= _BV(PIND4); else PIND &= ~_BV(PIND4);
  if (!isRunning) {
    assert(OCR1A == 0 && OCR1B == 0);
    if (OCR2A > maxVacuumPulse) maxVacuumPulse = OCR2A;
  } else {
    sawRun = true;
    assert(sawVacuum && us >= vacuumStartUs + 1000000ULL);
    assert(runScenario != 2); // late prevacuum STOP must never enter RUN
  }
  if (stopBrake_flag && !isRunning && !TestBoard::motorDriverEnabled) throw TestExit();
}

static void testFullRunStartStop() {
  for (runScenario = 0; runScenario <= 2; ++runScenario) {
    fresh(); requestStop(true);
    stopBrake_flag = false;
    TestBoard::nowUs = 0;
    PIND = _BV(PIND7) | _BV(PIND4);
    PINC = _BV(PINC5);
    sawRun = sawVacuum = sawCancel = previousDriver = false;
    vacuumStartUs = 0; maxVacuumPulse = 0;
    TestBoard::clockPollHook = runClock;
    bool exited = false;
    try { run(); } catch (const TestExit &) { exited = true; }
    TestBoard::clockPollHook = 0;
    assert(exited && sawVacuum && maxVacuumPulse > 0);
    assert(sawRun == (runScenario != 2));
    assert(sawCancel == (runScenario == 1));
    stopped();
  }
  puts("[S6] full run: qualified START, prevacuum cancel/rearm, late STOP before RUN, normal STOP to disabled outputs");
}

static void calibrationClock() {
  assert(!isRunning && !TestBoard::motorDriverEnabled);
  assert(OCR1A == 0 && OCR1B == 0 && OCR2A == 0);
  if (TestBoard::nowUs > 61000000ULL) throw TestExit();
}

static void testCalibrationWaitHasNoBypass() {
  fresh(); requestStop(true);
  TestBoard::nowUs = 0;
  resetCalibrationValues();
  TestBoard::clockPollHook = calibrationClock;
  bool timedOut = false;
  try { waitForValidCalibration(); } catch (const TestExit &) { timedOut = true; }
  TestBoard::clockPollHook = 0;
  assert(timedOut && TestBoard::nowUs > 60000000ULL);
  assert(!calibrationValid());
  setupCalibration();
  waitForValidCalibration(); // valid calibration is allowed without bypass
  assert(!isRunning && !TestBoard::motorDriverEnabled);
  puts("[S7] invalid calibration still blocked after 61 simulated seconds, valid calibration exits");
}

int main() {
  puts("ATLAS v4 native safety regression (not hardware validation)");
  testStopRamp();
  testEmergencyDebounceAndStalls();
  testDynamicBridges();
  testOfflineGates();
  testSensorsAndAdc();
  testSparsePatternAndRampLoss();
  testClockRollover();
  testFullRunStartStop();
  testCalibrationWaitHasNoBypass();
  puts("All safety tests passed.");
}