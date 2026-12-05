#ifndef VELOX_V1_FIRMWARE_HARNESS_H
#define VELOX_V1_FIRMWARE_HARNESS_H

#include "stubs/Arduino.h"

// Function prototypes mirroring Arduino IDE preprocessing across the 5 .ino tabs.
void UIInit();
bool readButton_1();
bool readButton_2();
bool readReady();
bool readGo();
bool readStartIdle();
bool startSignalLow();
void setLED_0(bool _state);
void setLED_1(bool _state);
void setLED_2(bool _state);
void setLEDS(bool _state);
void displayNumber(uint8_t number);
void toggleLED_2();
void confirmAnimation(int _time, byte _cycles);
void bootAnimation();

void motorsInit();
void enableMotorDrivers();
void disableMotorDrivers();
void setPWM_Impeller(int val);
void setPWM_MotorL(int val);
void setPWM_MotorR(int val);
void mixDifferentialMotors(int basePWM, int steerPWM, int &outL, int &outR);

void sensorsInit();
void setADCChannel(byte channel);
byte readADC();
void readRawSensors();
byte computeMedianContrast();
void resetAmbientLightTracker();
void resetCalibrationValues();
void computeSensorCalibrationTables();
bool calibrationValid();
void calibrateSensors();
void processCalibratedSensors();
void readCalibratedSensors();
void readOtherADCs();

void waitForValidCalibration();
void writeControlOutputs();
void runInit();
void updateVelocityLaunchRamp();
void requestStop(bool immediate);
void updateStopOutputs();
void computePivotRecoveryPWMs(int basePWM, bool pivotRight, bool brakeSpin, int &outL, int &outR);
void updatePeriod();
void serviceRunControl();
void run();
void disableRobot();

// Define motor sign constants BEFORE v1.ino (just like Motors.ino does in Arduino IDE?
// Wait: in Arduino IDE, v1.ino is concatenated BEFORE Motors.ino! Macros are expanded at use
// site inside Motors.ino, so v1.ino -> Motors.ino -> RunControl.ino -> Sensors.ino -> UI.ino
// matches exact Arduino IDE concatenation order!)
#include "../v1.ino"
#include "../Motors.ino"
#include "../RunControl.ino"
#include "../Sensors.ino"
#include "../UI.ino"

#endif  // VELOX_V1_FIRMWARE_HARNESS_H
