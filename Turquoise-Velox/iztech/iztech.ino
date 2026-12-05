/*
  Turquoise-Velox IZTECH (iztech.ino) - 8m Straight Sprint + 1m Active Brake
  Team Turquoise - IZTECH RoboLeague Hizli Cizgi Kategorisi

  Hardware Platform:
    ATLAS Rev. 1.4.3 (ATmega328P-AU @ 16 MHz, 16x QRE1113GR, 2x BTN9960LV,
    2x Coreless 1023 drive motors, 1x Coreless 1023 suction impeller, MEBSTART)

  Base Architecture Attribution:
    Hardware initialization, Timer1/Timer2 PWM, MUX/ADC channel mapping, and UI
    port definitions follow ATLAS 1.4.3 (c) 2026 EXOTIC TEAM MX (CC BY-NC-ND 4.0).

  3S BATTERY CRITICAL HARDWARE RULES (READ BEFORE POWER-ON):
    1) Suction turbine MUST be connected ONLY to the 2S tap (GND..2S, 7.4-8.4V)
       of the 3S balance connector. Keep SB1 jumper OPEN! Never feed 3S to turbine.
    2) Keep 3S charge <= 12.4V (4.13V/cell) per ATLAS manual p.5.
    3) 8m sprint takes ~2.0-2.5s (well under 8s 3S motor thermal limit).
       Because the 78M05 5V regulator dissipates ~2.2x more heat on 3S than 2S,
       limit total power-on time per heat to <= 25s and cool 1-2 min between heats!

  Track & Strategy (IZTECH RoboLeague):
    - 8.0 m straight black line on white vinyl (musamba) + 1.0 m all-white brake zone.
    - Perpendicular black bars at Start (0 m) and Finish (8 m) -> pass dead straight.
    - Zero dashed-line/corner/loop state machines -> ultra-clean, rail-straight sprint PD.
    - Autonomous finish stop: when ALL 16 sensors read white for FINISH_WHITE_CONFIRM_FRAMES
      (after seeing the line & clearing start):
        Stage 0 (FINISH_CLEAR_DELAY_MS): brief straight coast while turbine boosts to max
                suction so rear chassis (24.5 cm) clears the finish line cleanly.
        Stage 1 (BRAKE_REVERSE_TIME_MS): tapered reverse-thrust pulse (proportional to
                selected speed) + max turbine vacuum (215 PWM) for sharp deceleration.
        Stage 2 (BRAKE_HOLD_TIME_MS):    electromagnetic coil short-brake (INH=1, PWM=0)
                + max turbine vacuum clamp to kill final motion with ZERO backward roll.
        Stage 3 (LOCKOUT):               impeller=0, INH=0, permanent standby lockout.
*/

//  =============================
//  U S E R   P A R A M E T E R S
//  =============================

#define MOTOR_L_SIGN NOT_INVERTED  // left motor direction
#define MOTOR_R_SIGN NOT_INVERTED  // right motor direction

// Straight-line high-speed sprint PD gains (high-speed 3S phase-margin tuned:
// gentle KP keeps natural frequency well below motor lag pole; high filtered KD gives
// overdamped rail-straight tracking at 4+ m/s on 3S AND crisp tracking on 2S!).
#define KP 0.018f
#define KD 0.650f

// Speed selection (adjust in ARMED via SW1 -10 / SW2 +10):
// Recommended 3S progression on real vinyl mat: 150 -> 180 -> 200 -> 210 PWM.
#define BASE_VELOCITY_PWM 150  // safe starting base PWM (6x SW2 clicks -> 210 PWM)
#define MIN_VELOCITY_PWM 60
#define MAX_VELOCITY_PWM 250
#define VELOCITY_PWM_STEP 10

// Suction impeller PWM (2S tap ONLY! Manual max recommended = 215):
// Slightly lower during 8m sprint reduces skirt drag; boosts to max 215 during braking!
#define IMPELLER_RUN_PWM 190
#define IMPELLER_BRAKE_PWM 215

// Progressive anti-wheelspin launch ramp (IZTECH paper-test dry rubber tires on vinyl)
#define RUN_VELOCITY_RAMP_TIME_MS 250UL

//  ====================================================
//  I Z T E C H   F I N I S H   &   B R A K E   T U N I N G
//  ====================================================

// Consecutive all-white 750 us frames to trigger finish braking (4 frames = 3.0 ms:
// rejects single-frame glare/seam specks while adding only ~1.2 cm at 4 m/s).
#define FINISH_WHITE_CONFIRM_FRAMES 4

// Minimum run time (ms) before finish trigger arms (protects launch; allows >=0.5m bench tests)
#define FINISH_ARM_MIN_RUN_MS 150UL

// Stage 0: Straight coast after crossing into white so the 24.5 cm rear chassis clears
// the finish line. Tune on the real IZTECH mat:
//   - 3S @ 180..210 PWM: 15..25 ms (braking distance alone is already 50..70 cm > 24.5 cm!)
//   - 3S @ 150 PWM / 2S @ 180..210 PWM: 35..60 ms
//   - Slow 2S @ 100..140 PWM test: 70..110 ms
#define FINISH_CLEAR_DELAY_MS 20UL

// Stage 1: Tapered reverse braking pulse (scales with velocityPWM / BRAKE_REF_VELOCITY_PWM).
// Increase BRAKE_REVERSE_PWM or BRAKE_REVERSE_TIME_MS if robot stops >85 cm past finish;
// decrease if robot stops too early (<35 cm) or twitches backward!
#define BRAKE_REVERSE_PWM 145          // peak reverse magnitude at 210 PWM (applied as -145 -> 0)
#define BRAKE_REF_VELOCITY_PWM 210     // reference PWM for proportional scaling
#define BRAKE_REVERSE_TIME_MS 170UL    // duration of tapered reverse pulse (ms)

// Stage 2: Electromagnetic short-brake (INH=1, L=0, R=0) + max vacuum clamp hold
// Eliminates residual creep with ZERO possibility of rolling backward!
#define BRAKE_HOLD_TIME_MS 350UL

//  =====================================
//  A D V A N C E D   P A R A M E T E R S
//  =====================================

const bool areMotorsEnabled = true;

// Timing & MEBSTART signal confirmation (identical to proven Team Turquoise MEBSTART UX)
#define CONTROL_LOOP_PERIOD_US 750UL
#define DERIVATIVE_REFERENCE_US 750UL
#define CONTROL_STALL_STOP_US 20000UL
#define START_IMPELLER_RAMP_TIME_MS 1000UL
#define STOP_BRAKE_TIME_MS 300UL        // fast controlled stop on referee remote STOP

#define START_IDLE_CONFIRM_MS 50UL
#define START_SIGNAL_CONFIRM_MS 60UL
#define STOP_SIGNAL_CONFIRM_MS 80UL

// Motor PWM limits
#define CONTROL_MAX_PWM_FORWARD 250
#define CONTROL_MAX_PWM_BACKWARD (-180) // allows crisp reverse braking pulse during Stage 1

// Straight-line steering protection (prevents sudden high-speed swerve on vinyl seam)
#define SPRINT_MAX_STEER_PWM 110

// Wide horizontal bar threshold (Start Line / Finish Line perpendicular bars -> drive straight)
#define WIDE_BAR_MIN_SENSORS 8

// Safety timeout if robot runs continuously > 9.0 s (3S motor thermal protection + runaway guard)
#define MAX_RUN_SAFETY_MS 9000UL

//  ====================================================
//  S E N S O R   &   L I G H T I N G   P A R A M E T E R S
//  ====================================================

#define TOTAL_SENSORS 16
#define LINE_CENTER_POSITION 7500
#define SENSORS_THRESHOLD_PCT 50

// Calibration quality & balance gate (0..255 raw ADC scale)
#define CAL_MIN_CONTRAST 40
#define CAL_MIN_BALANCE_PCT 35
#define CAL_READY_CONTRAST 70

// Dynamic ambient-light compensation (glare-proof on shiny white IZTECH vinyl!)
#define DYNAMIC_MIN_CONTRAST 70
#define DYNAMIC_NOISE_MARGIN 24
#define AMBIENT_FLOOR_TRACK_MAX 115
#define AMBIENT_PEAK_TRACK_MIN 130

//  =====================================================
//  G L O B A L   V A R I A B L E S  /  C O N S T A N T S
//  =====================================================

byte rawSensorValues[TOTAL_SENSORS];
byte sensorValues[TOTAL_SENSORS];
byte activeSensorsCount = 0;
bool invertSensorReads = false;
byte ADC6_value = 0;
byte ADC7_value = 0;
extern bool sensorReadFault;

unsigned long currentTime = 0;

void setup() {
  cli();

  UIInit();
  sensorsInit();
  motorsInit();

  sei();

  bootAnimation();

  //  ===================
  //  I D L E   S T A T E
  //  ===================
  // SW2 = Black line on white vinyl (IZTECH track: invertSensorReads = true)
  // SW1 = White line on black surface
  while (!readButton_1() && !readButton_2())
    ;

  invertSensorReads = readButton_2();

  // Wait for button release so calibration is never skipped
  while (readButton_1() || readButton_2()) delay(10);
  delay(150);

  calibrateSensors();
  waitForValidCalibration();

  while (readButton_1() || readButton_2()) delay(10);
  delay(200);

  run();
}

void loop() {
}

void waitForValidCalibration() {
  while (readButton_1() || readButton_2()) delay(10);

  while (!calibrationValid() || sensorReadFault) {
    const bool blink = ((millis() / 200UL) % 2UL) != 0;
    setLED_0(blink);
    setLED_1(!blink);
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
}
