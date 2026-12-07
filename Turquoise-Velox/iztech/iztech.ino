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
    - 2 robots launch simultaneously on referee IR START -> ZERO post-START standstill
      pre-vacuum delay! Wheels (250 ms) and suction turbine (180 ms) ramp in parallel
      immediately upon 30 ms START confirmation.
    - Perpendicular black bars at Start (0 m) and Finish (8 m) -> pass dead straight.
    - Zero dashed-line/corner/loop state machines -> ultra-clean, rail-straight sprint PD.
    - Autonomous finish stop: when ALL 16 sensors read white for FINISH_WHITE_CONFIRM_FRAMES
      (after seeing the line & clearing FINISH_ARM_MIN_RUN_MS):
        Stage 0 (FINISH_CLEAR_DELAY_MS): brief straight coast while turbine boosts to max
                suction so rear chassis (24.5 cm) clears the finish line cleanly.
        Stage 1 (BRAKE_PRE_SHORT_MS):    electromagnetic short-brake buffer (INH=1, 0 PWM)
                + 215 vacuum sheds peak back-EMF & gear backlash before reverse torque!
        Stage 2 (BRAKE_REVERSE_TIME_MS): ramp-in + tapered reverse-thrust pulse (proportional
                to selected speed) + max turbine vacuum (215 PWM) for controlled braking.
        Stage 3 (BRAKE_HOLD_TIME_MS):    electromagnetic coil short-brake (INH=1, PWM=0)
                + max turbine vacuum clamp to kill final motion with ZERO backward roll.
        Stage 4 (LOCKOUT):               impeller=0, INH=0, permanent standby lockout.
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

// Progressive anti-wheelspin parallel launch ramps (ZERO post-START standstill delay!)
// Turbine reaches full 190 PWM at 180 ms while wheels ramp to target over 250 ms.
#define RUN_VELOCITY_RAMP_TIME_MS 250UL
#define RUN_IMPELLER_RAMP_TIME_MS 180UL

//  ====================================================
//  I Z T E C H   F I N I S H   &   B R A K E   T U N I N G
//  ====================================================

// Consecutive all-white 750 us frames to trigger finish braking (6 frames = 4.5 ms:
// rejects brief vinyl glare/ripple bounces while adding only ~1.8 cm at 4 m/s).
#define FINISH_WHITE_CONFIRM_FRAMES 6

// Minimum run time (ms) before finish trigger arms (protects first ~3.5 m of 8 m sprint
// from vinyl seams/ripples; lower to 150UL ONLY for short <1 m desk tests).
#define FINISH_ARM_MIN_RUN_MS 900UL

// Stage 0: Brief straight coast after crossing into white so the 24.5 cm rear chassis
// clears the finish line while the suction turbine spools up to 215 PWM max downforce.
//   - 3S @ 180..210 PWM: 10..20 ms
//   - 3S @ 150 PWM / 2S @ 180..210 PWM: 30..50 ms
//   - Slow 2S @ 100..140 PWM test: 60..90 ms
#define FINISH_CLEAR_DELAY_MS 15UL

// Stage 1: Electromagnetic short-brake buffer (INH=1, 0 PWM) + 215 PWM max vacuum!
// Sheds peak forward speed & back-EMF before reverse pulse so 7.4V Coreless 1023 brushes
// and pinions never take an instantaneous +210 -> -145 plug-braking current spike on 3S.
#define BRAKE_PRE_SHORT_MS 30UL

// Stage 2: Smooth ramp-in + tapered reverse braking pulse (scales with velocityPWM / 210).
// Ramps 0 -> -peak over BRAKE_REVERSE_RAMP_IN_MS, then tapers -peak -> 0 cleanly.
// Increase BRAKE_REVERSE_PWM or BRAKE_REVERSE_TIME_MS if robot stops >85 cm past finish;
// decrease if robot stops too early (<35 cm) or twitches backward!
#define BRAKE_REVERSE_PWM 125          // peak reverse magnitude at 210 PWM (applied as 0 -> -125 -> 0)
#define BRAKE_REF_VELOCITY_PWM 210     // reference PWM for proportional scaling
#define BRAKE_REVERSE_RAMP_IN_MS 20UL  // soft ramp-in into reverse torque (brush/gear protection)
#define BRAKE_REVERSE_TIME_MS 150UL    // total duration of reverse braking stage (ms)

// Stage 3: Electromagnetic short-brake (INH=1, L=0, R=0) + max vacuum clamp hold
// Eliminates residual creep with ZERO possibility of rolling backward!
#define BRAKE_HOLD_TIME_MS 350UL

//  =====================================
//  A D V A N C E D   P A R A M E T E R S
//  =====================================

const bool areMotorsEnabled = true;

// Timing & MEBSTART signal confirmation (fast drag-race launch, zero standstill pre-vacuum)
#define CONTROL_LOOP_PERIOD_US 750UL
#define DERIVATIVE_REFERENCE_US 750UL
#define CONTROL_STALL_STOP_US 20000UL
#define STOP_BRAKE_TIME_MS 300UL        // fast controlled stop on referee remote STOP

#define START_IDLE_CONFIRM_MS 50UL
#define START_SIGNAL_CONFIRM_MS 30UL    // crisp 30 ms drag-race launch confirm (rejects EMI glitches)
#define STOP_SIGNAL_CONFIRM_MS 80UL

// Motor PWM limits
#define CONTROL_MAX_PWM_FORWARD 250
#define CONTROL_MAX_PWM_BACKWARD (-140) // safe reverse cap for 7.4V Coreless 1023 motors on 3S

// Straight-line steering protection (prevents sudden high-speed swerve on vinyl seam)
#define SPRINT_MAX_STEER_PWM 110

// Wide horizontal bar threshold (Start Line / Finish Line perpendicular bars -> drive straight)
#define WIDE_BAR_MIN_SENSORS 8

// Safety timeouts strictly inside ATLAS manual p.27 8-second 3S motor thermal limit!
#define MAX_RUN_SAFETY_MS 7000UL
#define NO_LINE_START_FAILSAFE_MS 500UL  // abort quickly if placed off-line and never sees black at launch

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

// Dynamic ambient-light compensation (glare-proof on shiny white IZTECH vinyl,
// while DYNAMIC_MIN_PEAK prevents white-floor shadow gradients from masking the 1m brake zone!)
#define DYNAMIC_MIN_CONTRAST 70
#define DYNAMIC_MIN_PEAK 100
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

uint32_t currentTime = 0;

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
    const bool blink = ((uint32_t)(millis() / 200UL) % 2UL) != 0;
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
  delay(150);
  confirmAnimation(250, 2);
}
