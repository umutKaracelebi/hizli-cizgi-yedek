/*
  Turquoise-Velox v1 (v1.ino) - High-Performance Line Follower Firmware
  Team Turquoise - Odemis Ayhan Kokmen Fen Lisesi

  Hardware Platform:
    ATLAS Rev. 1.4.3 (ATmega328P-AU @ 16 MHz, 16x QRE1113GR, 2x BTN9960LV,
    2x Coreless 1023 drive motors, 1x Coreless 1023 suction impeller, MEBSTART)

  Base Architecture Attribution:
    Hardware initialization, Timer1/Timer2 PWM, MUX/ADC channel mapping, and UI
    port definitions follow ATLAS 1.4.3 (c) 2026 EXOTIC TEAM MX (CC BY-NC-ND 4.0).
    Keep modified derivatives private in accordance with the original notice.

  Core Design Principles (v1):
    1) Exact manufacturer hardware interface + MEBSTART active-LOW start/stop UX:
       WAIT_IDLE (5V) -> ARMED (LED0 blink, SW1/SW2 speed) ->
       PREVACUUM (1s ramp, LED2 blink, cancellable by STOP) ->
       RUN (150ms wheel launch ramp, continuous vacuum) ->
       STOP (80ms confirm, 500ms monotonic brake or immediate on reverse/emerg) ->
       PERMANENT LOCKOUT (reset required).
    2) Pure geometry & sensor-history track logic (ZERO time-based maneuvers):
       - White gap classification strictly from pre-loss black sensor geometry:
         center corridor (S3..S12) -> straight dashed-line bridge (zero swerve),
         left-shifted / left corner -> immediate left turn recovery,
         right-shifted / right corner -> immediate right turn recovery.
       - Perpendicular crossings / loop intersections (both sides black) ->
         drive dead straight until narrow outgoing line reappears (no fixed ms hold).
       - Unilateral 90-deg corner arms (center + one outer edge) -> early decisive
         corner carve before losing the line (never misclassified as intersection).
       - Multi-cluster continuity selection on acute / split patterns.
    3) Competition-grade calibration & ambient-light resilience:
       - Fast pipelined 16-sensor ADC scan (1333 Hz / 750 us budget, 0% overrun).
       - Glitch-rejected sweeping calibration (~2.4 ms confirm window catches 20 mm
         line accurately even on brisk sweeps) with live LED readiness feedback
         and per-sensor contrast + balance gate.
       - Zero-division fixed-point normalization + instantaneous per-frame dynamic
         floor/thresholding + slow-tracked ambient midpoint for glare/shadow immunity.
    4) Differential-preserving motor saturation:
       - Automatically transfers forward PWM overflow to inner wheel braking so
         steering torque stays 100% intact across 60..250 PWM without speed-table
         retuning.
*/

//  =============================
//  U S E R   P A R A M E T E R S
//  =============================

#define MOTOR_L_SIGN NOT_INVERTED  // left motor direction
#define MOTOR_R_SIGN NOT_INVERTED  // right motor direction

#define KP 0.050f  // line control proportional gain (manufacturer reference: 0.05)
#define KD 0.350f  // line control derivative gain at 750 us loop (manufacturer reference: 0.35)

#define BASE_VELOCITY_PWM 100  // power-on default base PWM (adjust in ARMED via SW1/SW2)
#define MIN_VELOCITY_PWM 60    // minimum selectable base PWM
#define MAX_VELOCITY_PWM 250   // maximum selectable base PWM
#define VELOCITY_PWM_STEP 10   // PWM change per SW1/SW2 press

#define IMPELLER_PWM 200  // suction impeller fan PWM (2S supply only; keep <= 215)

#define RUN_VELOCITY_RAMP_TIME_MS 150  // wheel soft-launch ramp time (ms)

//  =====================================
//  A D V A N C E D   P A R A M E T E R S
//  =====================================

const bool areMotorsEnabled = true;

// Timing (hardware cadence, MEBSTART signal filter, ramps, and pure safety limits)
#define CONTROL_LOOP_PERIOD_US 750UL       // 1333 Hz deterministic control period
#define DERIVATIVE_REFERENCE_US 750UL      // KD reference dt matching 750 us loop
#define CONTROL_STALL_STOP_US 20000UL      // emergency cutoff if loop stalls >= 20 ms
#define START_IMPELLER_RAMP_TIME_MS 1000UL // MEBSTART pre-vacuum ramp duration
#define STOP_BRAKE_TIME_MS 500UL           // controlled linear brake duration

// MEBSTART signal stability filters (active-LOW: 5V HIGH = idle/STOP, 0V LOW = START)
#define START_IDLE_CONFIRM_MS 50UL    // required continuous HIGH before ARMED
#define START_SIGNAL_CONFIRM_MS 60UL  // required continuous LOW to confirm START
#define STOP_SIGNAL_CONFIRM_MS 80UL   // required continuous HIGH to confirm STOP

// Motor PWM hardware limits
#define CONTROL_MAX_PWM_FORWARD 250
#define CONTROL_MAX_PWM_BACKWARD (-120)

// Pure hardware safety failsafes (NEVER alter driving maneuvers; only cut power off-track)
#define DASH_FAILSAFE_MS 500UL          // continuous all-white straight runaway cutoff (covers 60mm gaps even at 60 PWM)
#define PIVOT_FAILSAFE_MS 500UL         // continuous single-direction off-track pivot cutoff (prevents multi-spin runaway)
#define INTERSECTION_FAILSAFE_MS 450UL  // endless dark-floor / stuck-intersection cutoff (covers >=13 dark sensors)
#define LOST_LINE_FAILSAFE_MS 1200UL    // overall upper safety ceiling

//  ====================================================
//  S E N S O R   &   L I G H T I N G   P A R A M E T E R S
//  ====================================================

#define TOTAL_SENSORS 16
#define LINE_CENTER_POSITION 7500

// Threshold ratio between active floor and peak (50% = balanced line width)
#define SENSORS_THRESHOLD_PCT 50

// Calibration quality gate (0..255 raw ADC scale)
#define CAL_MIN_CONTRAST 40            // minimum (max - min) required on every sensor
#define CAL_MIN_BALANCE_PCT 35         // each sensor must reach >= 35% of median contrast
#define CAL_READY_CONTRAST 70          // contrast threshold for "all 16 ready" fast LED blink

// Dynamic ambient-light compensation (0..255 normalized per-sensor scale)
#define DYNAMIC_MIN_CONTRAST 70        // frameMax - frameMin needed to trust live contrast
#define DYNAMIC_MIN_PEAK 100           // minimum frameMax to treat contrast as a real line (blocks white-floor shadow gradients)
#define DYNAMIC_NOISE_MARGIN 24        // minimum height above frameMin to be counted active
#define AMBIENT_FLOOR_TRACK_MAX 115    // upper clamp for slow-tracked background floor
#define AMBIENT_PEAK_TRACK_MIN 130     // lower clamp for slow-tracked line peak

//  ====================================================
//  G E O M E T R Y   L O G I C   P A R A M E T E R S
//  ====================================================
// All rules below are sample-count and sensor-geometry based (ZERO maneuver timers).

#define DASH_CENTER_HALF_BAND 3400     // |pos - 7500| <= 3400 (~+-27 mm) stays straight over white gaps
#define DASH_OUTER_MIN_IDX 3           // only outer sensors S0..S2 (left) or S13..S15 (right) latch edge exit
#define DASH_OUTER_MAX_IDX 12
#define EDGE_LATCH_CONFIRM_FRAMES 2    // consecutive outer-edge frames (~1.5 ms) rejects 1-frame dash-end noise
#define CURVE_CLEAR_HALF_BAND 2600     // normal curve clears exitDir quickly once back within +-2600 (~+-21 mm)
#define CURVE_CLEAR_FRAMES 6           // consecutive frames (~4.5 ms) clears normal curve memory before dashes
#define CORNER_CLEAR_HALF_BAND 1200    // confirmed 90-deg / acute V-tip requires tight centering to clear
#define CORNER_CLEAR_FRAMES 24         // consecutive narrow frames (~18 ms) protects slow acute V-tips
#define SPLIT_BRANCH_MAX_DIST 4200     // max distance (~33.6 mm) for acute V-leg memory; ignores 40 mm Fibonacci markers

#define REACQUIRE_CONFIRM_FRAMES 2     // consecutive consistent frames in center band to exit gap/turn/cross
#define DASH_EDGE_REACQUIRE_FRAMES 4   // extra confirm frames (~3 ms) if dash sees extreme outer edge (|err|>4500)
#define DASH_REACQUIRE_CENTER_BAND 4500
#define REACQUIRE_CONSISTENCY_BAND 2200

#define CORNER_CONFIRM_FRAMES 5        // consecutive unilateral-arm frames (~3.75 ms) to reject tilted + crossings
#define CORNER_EDGE_WEIGHT_PCT 65      // blend toward outer edge (0=centroid, 100=outermost sensor)

#define TURN_RECOVERY_MIN_OUTER 95     // minimum outer wheel PWM during corner-loss pivot
#define TURN_RECOVERY_MAX_OUTER 165    // capped outer wheel PWM so pivot stays tight (no forward fly-off)

// Include pure geometry state machine after constants are defined
#include "TrackLogic.h"

//  =====================================================
//  G L O B A L   V A R I A B L E S  /  C O N S T A N T S
//  =====================================================

// Sensors
byte rawSensorValues[TOTAL_SENSORS];
byte sensorValues[TOTAL_SENSORS];
byte activeSensorsCount = 0;
bool invertSensorReads = false;
byte ADC6_value = 0;
byte ADC7_value = 0;
extern bool sensorReadFault;

// Time (explicit 32-bit unsigned for identical rollover on AVR & 64-bit desktop tests)
uint32_t currentTime = 0;

void setup() {
  cli();  // disable global interrupts during peripheral init

  UIInit();
  sensorsInit();
  motorsInit();

  sei();  // enable global interrupts

  bootAnimation();  // LED2 boot indicator

  //  ===================
  //  I D L E   S T A T E
  //  ===================
  // SW2 = Black line on white surface (Pist 1 / Fibonacci / Robotex)
  // SW1 = White line on black surface (inverted arena)
  while (!readButton_1() && !readButton_2())
    ;

  invertSensorReads = readButton_2();

  // Wait for button release so holding SW1/SW2 never skips calibration
  while (readButton_1() || readButton_2()) delay(10);
  delay(150);

  calibrateSensors();
  waitForValidCalibration();

  // Wait for calibration-end button release before entering MEBSTART ARMED
  while (readButton_1() || readButton_2()) delay(10);
  delay(200);

  run();
}

void loop() {
}

void waitForValidCalibration() {
  // Never start with incomplete/faulty calibration; press any button to recalibrate
  while (readButton_1() || readButton_2()) delay(10);

  while (!calibrationValid() || sensorReadFault) {
    const bool blink = ((uint32_t)(millis() / 200UL) % 2UL) != 0;
    setLED_0(blink);
    setLED_1(!blink);  // alternating LED0/LED1 clearly signals calibration retry needed
    setLED_2(0);

    if (readButton_1() || readButton_2()) {
      while (readButton_1() || readButton_2()) delay(10);
      delay(100);
      sensorsInit();
      calibrateSensors();
      while (readButton_1() || readButton_2()) delay(10);
    }
    delay(10);
  }

  setLEDS(0);
  delay(150);
  confirmAnimation(250, 2);
}
