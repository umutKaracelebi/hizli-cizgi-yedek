export interface AtlasConfig {
  // Motor polarity
  MOTOR_L_SIGN: 1 | -1;
  MOTOR_R_SIGN: 1 | -1;

  // PD Control
  KP: number;
  KD: number;
  CONTROL_LOOP_PERIOD_US: number;

  // Velocity & PWM
  BASE_VELOCITY_PWM: number;
  MIN_VELOCITY_PWM: number;
  MAX_VELOCITY_PWM: number;
  VELOCITY_PWM_STEP: number;
  IMPELLER_PWM: number;
  CONTROL_MAX_PWM_FORWARD: number;
  CONTROL_MAX_PWM_BACKWARD: number;

  // Ramps & Brake
  RUN_VELOCITY_RAMP_TIME_MS: number;
  RUN_IMPELLER_RAMP_TIME_MS: number;
  STOP_BRAKE_TIME_MS: number;

  // Sensors & Calibration
  SENSORS_THRESHOLD_PCT: number;
  CAL_MIN_CONTRAST: number;

  // MEBSTART
  START_SIGNAL_CONFIRM_MS: number;
  STOP_SIGNAL_CONFIRM_MS: number;

  // Offline / Dashed Line / Sharp Corner Recovery (27 Eyl Team Turquoise)
  OFFLINE_DASH_CENTER_BAND: number;
  OFFLINE_DASH_STEER_MAX: number;
  OFFLINE_GAP_BRIDGE_MS: number;
  OFFLINE_DASH_COAST_MS: number;
  OFFLINE_DASH_REACQUIRE_BAND: number;
  OFFLINE_MIN_CONFIRM_LOOPS: number;
  OFFLINE_DASH_SIDE_CONFIRM_MS: number;
  REACQUIRE_DAMP_MS: number;
  REACQUIRE_STEER_CLAMP: number;
  OFFLINE_SEARCH_PWM: number;
  OFFLINE_SEARCH_FIRST_MS: number;
  OFFLINE_SEARCH_MAX_MS: number;
  OFFLINE_SEARCH_TRACK_MS: number;
  OFFLINE_FAILSAFE_MS: number;

  // Intersection
  INTERSECTION_HOLD_TIME_MS: number;
  INTERSECTION_MAX_MS: number;
}

export interface ConfigWarning {
  field: keyof AtlasConfig;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface ConfigPreset {
  id: string;
  name: string;
  subtitle: string;
  badge: string;
  config: Partial<AtlasConfig>;
}

export interface TrackZone {
  id: string;
  name: string;
  x: number;
  y: number;
  radiusMm: number;
  severity: 'info' | 'warning' | 'critical';
  note: string;
}

export interface TrackMarker {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TrackDefinition {
  id: string;
  name: string;
  shortName: string;
  category: string;
  season: string;
  isPrimary?: boolean;
  widthMm: number;
  heightMm: number;
  lineWidthMm: number;
  surface: 'white' | 'black';
  lineColor: 'black' | 'white';
  lengthMm: number;
  startPose: {
    x: number;
    y: number;
    headingDeg: number;
  };
  description: string;
  polylines: [number, number][][];
  markers?: TrackMarker[];
  zones?: TrackZone[];
  isCustom?: boolean;
}

export type EepromMode = 0 | 1 | 2 | 3 | 4 | 5;

export interface EepromHeader {
  magic: string;
  valid: boolean;
  version: number;
  mode: EepromMode | number;
  modeName: string;
  count: number;
  recordLength: number;
  flags: number;
  invertSensorReads: boolean;
  periodMs: number;
  reserved: number;
}

export interface EepromSensorFrame {
  index: number;
  tMs: number;
  sensors: number[]; // 16 channels 0..255
  position?: number; // computed 0..15000
  onLine?: boolean;
  activeCount?: number;
}

export interface EepromCalibrationData {
  max: number[];
  min: number[];
  threshold: number[];
  contrast: number[];
  minContrast: number;
  isValid: boolean;
  weakChannels: number[];
}

export interface EepromPositionSample {
  index: number;
  tMs: number;
  position: number;
  error: number;
  onLine: boolean;
}

export interface EepromPowerSample {
  index: number;
  tMs: number;
  pwm: number;
  adc6: number;
  adc7: number;
}

export interface EepromLogDecoded {
  sourceName: string;
  timestamp: string;
  sizeBytes: number;
  rawHex: string[]; // 1024 hex strings or bytes
  header: EepromHeader;
  sensorFrames?: EepromSensorFrame[];
  calibration?: EepromCalibrationData;
  positionSamples?: EepromPositionSample[];
  powerSamples?: EepromPowerSample[];
  powerSummary?: {
    onSamples: number;
    offSamples: number;
    adc6OnMin: number;
    adc6OnMax: number;
    adc6OffAvg: number;
    adc7OnMin: number;
    adc7OnMax: number;
    adc7OffAvg: number;
    adc6SagPct: number;
    adc7SagPct: number;
  };
}

export interface TraceSample {
  index: number;
  tMs: number;
  position: number; // 0..15000
  error: number; // -7500..+7500
  deltaError: number;
  pTerm: number;
  dTerm: number;
  pdOutput: number; // clamped ±1000
  pwmL: number;
  pwmR: number;
  onLine: boolean;
  state?: ControlStateLabel;
  xMm?: number;
  yMm?: number;
  speedMs?: number;
}

export interface TracePeak {
  index: number;
  tMs: number;
  type: 'error' | 'pd' | 'offline';
  value: number;
  label: string;
}

export interface TraceAnalysisResult {
  samples: TraceSample[];
  activeTimeMs: number;
  onLineTimeMs: number;
  offLineTimeMs: number;
  onLinePct: number;
  offLineExits: number;
  rmsError: number;
  maxAbsError: number;
  maxAbsPd: number;
  pdSaturationCount: number;
  peaks: TracePeak[];
  sampleRateHz: number;
}

export type ControlStateLabel =
  | 'PID'
  | 'INTERSECTION'
  | 'DASH_COAST'
  | 'TURN_BRIDGE'
  | 'SEARCH'
  | 'SEARCH_TRACK'
  | 'DAMPING'
  | 'BRAKE'
  | 'LOCKED';

export interface SimEnvironment {
  batteryVoltage: number; // e.g., 8.4V (2S full), 8.1V (2S nominal), 11.4V (3S)
  surfaceGrip: number; // 0.6..1.3 (dekota mat = 1.0)
  sensorNoise: number; // 0..25 ADC units
  maxSimTimeMs: number; // e.g. 25000 ms
  stepUs: number; // 750 us default
  startVelocityPwm?: number; // overrides BASE_VELOCITY_PWM
}

export interface SimulationFrame {
  tMs: number;
  xMm: number;
  yMm: number;
  headingRad: number;
  speedMs: number;
  lateralSlip: number;
  sensors: number[]; // 16 channels 0..255
  position: number;
  error: number;
  pdOutput: number;
  pwmL: number;
  pwmR: number;
  pwmImp: number;
  onLine: boolean;
  state: ControlStateLabel;
  distanceMm: number;
  lapProgress: number; // 0..1
}

export interface SimulationRunSummary {
  id: string;
  label: string;
  trackId: string;
  createdAt: string;
  color: string;
  completedLap: boolean;
  lapTimeMs: number | null;
  totalTimeMs: number;
  distanceMm: number;
  avgSpeedMs: number;
  maxSpeedMs: number;
  onLinePct: number;
  offLineEvents: number;
  intersectionsDetected: number;
  dashBridgesCompleted: number;
  failsafeTriggered: boolean;
  failsafeReason?: string;
  configSnapshot: {
    BASE_VELOCITY_PWM: number;
    KP: number;
    KD: number;
    IMPELLER_PWM: number;
    OFFLINE_DASH_COAST_MS: number;
  };
  frames: SimulationFrame[];
}

export interface LapRecord {
  id: string;
  date: string;
  trackId: string;
  trackName: string;
  lapTimeMs: number;
  firmware: string;
  velocityPwm: number;
  impellerPwm: number;
  kp: number;
  kd: number;
  batteryVoltage: number;
  batteryType: '2S' | '3S';
  status: 'CLEAN' | 'DNF' | 'DASH_ISSUE' | 'CORNER_OUT';
  notes: string;
  eepromFile?: string;
}

export interface UsbAspStatus {
  avrdudeFound: boolean;
  avrdudePath: string | null;
  avrdudeConfPath: string | null;
  avrGccFound: boolean;
  avrGccPath: string | null;
  connected: boolean;
  mcuSignature?: string;
  mcuName?: string;
  lastChecked: string;
  rawOutput?: string;
  error?: string;
}

export interface SavedLogInfo {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  modeName: string;
  count: number;
  valid: boolean;
}
