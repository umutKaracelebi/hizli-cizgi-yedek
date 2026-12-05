/*
  Motors.ino - Motor & Impeller Driver Module (Turquoise-Velox v1)
  Hardware: 2x Infineon BTN9960LV (Timer1 ~20.05 kHz), 1x Impeller MOSFET (Timer2 ~31.37 kHz)
  Base: ATLAS 1.4.3 (c) 2026 EXOTIC TEAM MX
*/

#define INH 12
#define INL1 6
#define INL2 9
#define INR1 5
#define INR2 10
#define PWMC 11

#define T_WAKEUP_US 5
#define T_STBY_US 300

#define NOT_INVERTED 1
#define INVERTED (-1)

#define MOTORS_PWM_PULSE_MAX (400 - 1)
#define MOTORS_PWM_RESOLUTION 255

#define IMP_PWM_PULSE_MAX 0xFF
#define IMP_PWM_RESOLUTION 0xFF

void motorsInit() {
  // motor drivers inhibit
  pinMode(INH, OUTPUT);

  // motor A driver (left)
  pinMode(INL1, OUTPUT);
  pinMode(INL2, OUTPUT);

  // motor B driver (right)
  pinMode(INR1, OUTPUT);
  pinMode(INR2, OUTPUT);

  // impeller
  pinMode(PWMC, OUTPUT);

  // digital outputs safe LOW
  digitalWrite(INH, 0);
  digitalWrite(INL1, 0);
  digitalWrite(INR1, 0);

  // Timer 1 configuration: Phase & Frequency Correct PWM, ICR1 top = 399 (~20.05 kHz @ 16 MHz)
  TCCR1A = _BV(COM1A1) | _BV(COM1B1) | _BV(WGM11);
  TCCR1B = _BV(WGM13) | _BV(CS10);

  ICR1 = MOTORS_PWM_PULSE_MAX;
  OCR1A = 0;
  OCR1B = 0;

  // Timer 2 configuration: Phase Correct PWM (~31.37 kHz @ 16 MHz)
  TCCR2A = _BV(COM2A1) | _BV(WGM20);
  TCCR2B = _BV(CS20);

  OCR2A = 0;
}

void enableMotorDrivers() {
  digitalWrite(INH, 1);
  delayMicroseconds(T_WAKEUP_US);
}

void disableMotorDrivers() {
  digitalWrite(INH, 0);
  digitalWrite(INL1, 0);
  digitalWrite(INR1, 0);
  OCR1A = 0;
  OCR1B = 0;
  delayMicroseconds(T_STBY_US);
}

void setPWM_Impeller(int val) {
  if (!areMotorsEnabled) return;

  if (val < 0) val = 0;
  uint16_t pulse = ((uint32_t)val * IMP_PWM_PULSE_MAX) / IMP_PWM_RESOLUTION;
  if (pulse > IMP_PWM_PULSE_MAX) pulse = IMP_PWM_PULSE_MAX;

  OCR2A = (uint8_t)pulse;
}

void setPWM_MotorL(int val) {
  if (!areMotorsEnabled) return;

  const int mag = val < 0 ? -val : val;
  uint16_t pulse = ((uint32_t)mag * MOTORS_PWM_PULSE_MAX) / MOTORS_PWM_RESOLUTION;
  if (pulse > MOTORS_PWM_PULSE_MAX) pulse = MOTORS_PWM_PULSE_MAX;

  const int signedVal = val * MOTOR_L_SIGN;
  if (signedVal > 0) {
    digitalWrite(INL1, 0);
    OCR1A = pulse;
  } else if (signedVal < 0) {
    digitalWrite(INL1, 1);
    OCR1A = MOTORS_PWM_PULSE_MAX - pulse;
  } else {
    digitalWrite(INL1, 0);
    OCR1A = 0;
  }
}

void setPWM_MotorR(int val) {
  if (!areMotorsEnabled) return;

  const int mag = val < 0 ? -val : val;
  uint16_t pulse = ((uint32_t)mag * MOTORS_PWM_PULSE_MAX) / MOTORS_PWM_RESOLUTION;
  if (pulse > MOTORS_PWM_PULSE_MAX) pulse = MOTORS_PWM_PULSE_MAX;

  const int signedVal = val * MOTOR_R_SIGN;
  if (signedVal > 0) {
    digitalWrite(INR1, 1);
    OCR1B = MOTORS_PWM_PULSE_MAX - pulse;
  } else if (signedVal < 0) {
    digitalWrite(INR1, 0);
    OCR1B = pulse;
  } else {
    digitalWrite(INR1, 0);
    OCR1B = 0;
  }
}

// Differential-preserving saturation:
// If base + |steer| exceeds CONTROL_MAX_PWM_FORWARD, transfer the excess
// to decelerate/reverse the inner wheel instead of losing steering torque.
// Result: robot automatically sheds speed into sharp corners while keeping
// full selected velocity on straights across the entire 60..250 PWM range.
void mixDifferentialMotors(int basePWM, int steerPWM, int &outL, int &outR) {
  int left = basePWM + steerPWM;
  int right = basePWM - steerPWM;

  if (left > CONTROL_MAX_PWM_FORWARD) {
    right -= (left - CONTROL_MAX_PWM_FORWARD);
    left = CONTROL_MAX_PWM_FORWARD;
  } else if (right > CONTROL_MAX_PWM_FORWARD) {
    left -= (right - CONTROL_MAX_PWM_FORWARD);
    right = CONTROL_MAX_PWM_FORWARD;
  }

  if (left < CONTROL_MAX_PWM_BACKWARD) left = CONTROL_MAX_PWM_BACKWARD;
  if (right < CONTROL_MAX_PWM_BACKWARD) right = CONTROL_MAX_PWM_BACKWARD;

  outL = left;
  outR = right;
}
