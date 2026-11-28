import type { AtlasConfig, ConfigPreset, ConfigWarning } from './types.ts';

export const ATLAS_HARDWARE = {
  model: 'ATLAS Rev. 1.4.3',
  team: 'Team Turquoise · Ödemiş Ayhan Kökmen Fen Lisesi',
  mcu: 'ATmega328P-AU @ 16 MHz',
  flashBytes: 30720, // Arduino Nano bootloader / 32768 total
  sramBytes: 2048,
  eepromBytes: 1024,
  atlasTakimFlashBytes: 8328,
  atlasTakimSramBytes: 324,
  dimensionsCm: { width: 17, length: 24.5, height: 4.5 },
  weightDryG: 93,
  weight2SG: 118,
  sensorCount: 16,
  sensorModel: '16 × Vishay QRE1113GR (Analog MUX PORTC 0..3 → ADC4, ADLAR=1 8-bit)',
  sensorPitchMm: 8.0, // 15 * 8mm = 120mm active span
  sensorSpanMm: 120.0,
  sensorForwardOffsetMm: 105.0,
  wheelbaseMm: 115.0,
  motorDrivers: '2 × Infineon BTN9960LV (INH=D12, Timer1 ~20.05 kHz)',
  driveMotors: '2 × Coreless 1023 (7.4 V)',
  impellerMotor: '1 × Coreless 1023 (7.4 V) + Fan (Timer2 ~31.37 kHz, PWMC=D11)',
  regulator: '78M05 Linear 5V (Sıcaklık Limiti: Max 45 sn kesintisiz açık)',
  battery2S: { nominalV: 7.4, fullV: 8.4, minRecommendedV: 8.1 },
  battery3S: { nominalV: 11.1, maxManualV: 12.4, minRecommendedV: 12.1, maxTestSec: 8 },
  startModule: 'MEBSTART (Aktif-LOW: 5V bekleme → 0V START, D4/PD4)',
  programmer: 'USBasp v2.0 (6-pin ICSP: MOSI/MISO/SCK/RESET/VCC/GND)',
  uart: '115200 8N1 (CH340 USB-TTL, yalnızca GND+TX+RX — 5V bağlanmaz!)',
} as const;

export const ATLAS_PINOUT = [
  { subsystem: 'Sürüş Sol (BTN9960LV)', pins: 'INL1=D6, INL2=D9 (OC1A)', timer: 'Timer1 ~20 kHz', notes: 'ICR1=399, +200 / -120 PWM sınırı' },
  { subsystem: 'Sürüş Sağ (BTN9960LV)', pins: 'INR1=D5, INR2=D10 (OC1B)', timer: 'Timer1 ~20 kHz', notes: 'Diferansiyel sürüş, enkoder yok' },
  { subsystem: 'Sürücü Enable (INH)', pins: 'D12 (PB4)', timer: 'GPIO', notes: 'HIGH=Aktif, LOW=Uyku (fren sonrası kilit)' },
  { subsystem: 'Emiş Türbini (MOSFET)', pins: 'PWMC=D11 (OC2A)', timer: 'Timer2 ~31.37 kHz', notes: 'Yalnızca 2S balans beslemesi! Max önerilen 215' },
  { subsystem: 'Sensör MUX (16× QRE1113GR)', pins: 'S0..S3=A0..A3 (PC0..3), SIG=A4 (ADC4)', timer: 'ADC /16', notes: 'ADLAR=1 (0..255), 0..15000 ağırlıklı konum' },
  { subsystem: 'Yardımcı ADC6 / ADC7', pins: 'ADC6, ADC7 (TQFP-32)', timer: 'ADC /16', notes: 'Güç / pil çökmesi (sag) izleme (Mode 4 EEPROM)' },
  { subsystem: 'MEBSTART Girişi', pins: 'GO=D4 (PD4), RDY=D3 (boşta)', timer: 'INPUT_PULLUP', notes: 'Aktif-LOW: 5V idle, 0V START (60/150 ms teyit)' },
  { subsystem: 'Butonlar (SW1 / SW2)', pins: 'SW1=A5 (PC5), SW2=D7 (PD7)', timer: 'INPUT_PULLUP', notes: 'SW2=Siyah çizgi, SW1=Beyaz çizgi, SW1+SW2=Acil dur' },
  { subsystem: 'Durum LEDleri', pins: 'LED0=D2 (PD2), LED1=D8 (PB0), LED2=D13 (PB5)', timer: 'GPIO', notes: 'TraceMode ikili kod: LED0=4, LED2=2, LED1=1' },
  { subsystem: 'ICSP (USBasp)', pins: 'D11 MOSI, D12 MISO, D13 SCK, RESET, 5V, GND', timer: 'SPI ISP', notes: 'avrdude -c usbasp -p m328p (hedef besleme jumper açık!)' },
];

export const TRACE_MODE_MENU = [
  { id: 0, binary: '000', leds: '---', title: 'Tekerlek Motor Testi', eeprom: false, mode: null, desc: 'Sol/Sağ ileri-geri PWM 60 sırayla test (LED0=Sol, LED1=Sağ).' },
  { id: 1, binary: '001', leds: 'LED1', title: 'Tribün / Impeller + Güç İzi', eeprom: true, mode: 4, desc: 'SW1 seviye (50/100/150/200), SW2 aç/kapa. Otomatik 337×20ms ADC6/7 kaydı.' },
  { id: 2, binary: '010', leds: 'LED2', title: 'Canlı LED Sensör Testi', eeprom: false, mode: null, desc: 'Kalibrasyon sonrası aktif sensör sayısı (SW2 basılı: konum 0..7).' },
  { id: 3, binary: '011', leds: 'LED2+LED1', title: 'UI / MEBSTART Testi', eeprom: false, mode: null, desc: 'LED0=SW1, LED1=SW2, LED2=READY/GO giriş durumu.' },
  { id: 4, binary: '100', leds: 'LED0', title: 'EEPROM: Kalibrasyon (MAX/MIN/TH)', eeprom: true, mode: 2, desc: '16 sensör MAX, MIN, TH anlık görüntüsü (48 byte).' },
  { id: 5, binary: '101', leds: 'LED0+LED1', title: 'EEPROM: Ham Sensör İzi', eeprom: true, mode: 0, desc: '63 kayıt × 16 kanal × 50 ms (~3.15 sn) ham ADC (0..255).' },
  { id: 6, binary: '110', leds: 'LED0+LED2', title: 'EEPROM: Kalibre Sensör İzi', eeprom: true, mode: 1, desc: 'Kalibrasyon sonrası 63 kayıt × 16 kanal × 50 ms normalize veri.' },
  { id: 7, binary: '111', leds: 'LED0+LED2+LED1', title: 'EEPROM: Çizgi Konum İzi', eeprom: true, mode: 3, desc: '300 kayıt × 10 ms (3.0 sn) çizgi konumu (0..15000) + onLine bayrağı.' },
] as const;

export const DEFAULT_ATLAS_CONFIG: AtlasConfig = {
  MOTOR_L_SIGN: 1,
  MOTOR_R_SIGN: 1,

  KP: 0.05,
  KD: 0.35,
  CONTROL_LOOP_PERIOD_US: 750,

  BASE_VELOCITY_PWM: 100,
  MIN_VELOCITY_PWM: 60,
  MAX_VELOCITY_PWM: 160,
  VELOCITY_PWM_STEP: 10,
  IMPELLER_PWM: 200,
  CONTROL_MAX_PWM_FORWARD: 200,
  CONTROL_MAX_PWM_BACKWARD: -120,

  RUN_VELOCITY_RAMP_TIME_MS: 150,
  RUN_IMPELLER_RAMP_TIME_MS: 250,
  STOP_BRAKE_TIME_MS: 500,

  SENSORS_THRESHOLD_PCT: 50,
  CAL_MIN_CONTRAST: 30,

  START_SIGNAL_CONFIRM_MS: 60,
  STOP_SIGNAL_CONFIRM_MS: 150,

  OFFLINE_DASH_CENTER_BAND: 3500,
  OFFLINE_DASH_STEER_MAX: 300,
  OFFLINE_GAP_BRIDGE_MS: 15,
  OFFLINE_DASH_COAST_MS: 250,
  OFFLINE_DASH_REACQUIRE_BAND: 4500,
  OFFLINE_MIN_CONFIRM_LOOPS: 4,
  OFFLINE_DASH_SIDE_CONFIRM_MS: 40,
  REACQUIRE_DAMP_MS: 100,
  REACQUIRE_STEER_CLAMP: 150,
  OFFLINE_SEARCH_PWM: 120,
  OFFLINE_SEARCH_FIRST_MS: 100,
  OFFLINE_SEARCH_MAX_MS: 280,
  OFFLINE_SEARCH_TRACK_MS: 60,
  OFFLINE_FAILSAFE_MS: 800,

  INTERSECTION_HOLD_TIME_MS: 50,
  INTERSECTION_MAX_MS: 400,
};

export const ATLAS_PRESETS: ConfigPreset[] = [
  {
    id: 'safe-first-run',
    name: 'Güvenli İlk Koşu',
    subtitle: 'Düşük hız, geniş kesik penceresi, 2S başlangıç testi',
    badge: 'PWM 80',
    config: {
      BASE_VELOCITY_PWM: 80,
      MAX_VELOCITY_PWM: 120,
      IMPELLER_PWM: 180,
      KP: 0.045,
      KD: 0.32,
      OFFLINE_DASH_COAST_MS: 280,
    },
  },
  {
    id: 'pist1-balanced',
    name: 'Pist 1 Dengeli (27 Eyl)',
    subtitle: 'ATLAS_Takim aktif saha konfigürasyonu — 90° zigzag & kesik uyumlu',
    badge: 'PWM 100',
    config: { ...DEFAULT_ATLAS_CONFIG },
  },
  {
    id: 'pist1-race',
    name: 'Pist 1 Yarış',
    subtitle: 'Yüksek ortalama hız, sıkı KD sönümleme, tam vakum (210)',
    badge: 'PWM 135',
    config: {
      BASE_VELOCITY_PWM: 135,
      MAX_VELOCITY_PWM: 160,
      IMPELLER_PWM: 210,
      KP: 0.058,
      KD: 0.44,
      OFFLINE_DASH_COAST_MS: 210,
      REACQUIRE_DAMP_MS: 85,
      REACQUIRE_STEER_CLAMP: 170,
    },
  },
  {
    id: 'high-speed-limit',
    name: 'Hız Limiti (Açık Viraj)',
    subtitle: 'Oval/şikan veya geniş yarıçaplı pistler için 160 PWM tavanı',
    badge: 'PWM 160',
    config: {
      BASE_VELOCITY_PWM: 160,
      MAX_VELOCITY_PWM: 160,
      IMPELLER_PWM: 215,
      KP: 0.062,
      KD: 0.48,
      OFFLINE_DASH_COAST_MS: 180,
      CONTROL_MAX_PWM_FORWARD: 205,
    },
  },
];

export function validateAtlasConfig(cfg: AtlasConfig): ConfigWarning[] {
  const warnings: ConfigWarning[] = [];

  if (cfg.IMPELLER_PWM > 215) {
    warnings.push({
      field: 'IMPELLER_PWM',
      severity: 'error',
      message: `IMPELLER_PWM=${cfg.IMPELLER_PWM} üretici üst önerisini (215) aşıyor! Aşırı akım, pil çökmesi ve fan hasarı riski.`,
    });
  } else if (cfg.IMPELLER_PWM < 100 && cfg.BASE_VELOCITY_PWM >= 120) {
    warnings.push({
      field: 'IMPELLER_PWM',
      severity: 'warning',
      message: 'Yüksek hızda düşük türbin vakumu (PWM < 100) 90° köşelerde kaymaya yol açabilir.',
    });
  }

  if (cfg.MAX_VELOCITY_PWM > cfg.CONTROL_MAX_PWM_FORWARD - 40) {
    warnings.push({
      field: 'MAX_VELOCITY_PWM',
      severity: 'warning',
      message: `H3 Kuralı: MAX_VELOCITY_PWM (${cfg.MAX_VELOCITY_PWM}) > CONTROL_MAX_PWM_FORWARD - 40 (${cfg.CONTROL_MAX_PWM_FORWARD - 40}). Diferansiyel direksiyon payı daralır.`,
    });
  }

  if (cfg.BASE_VELOCITY_PWM > cfg.MAX_VELOCITY_PWM) {
    warnings.push({
      field: 'BASE_VELOCITY_PWM',
      severity: 'error',
      message: 'BASE_VELOCITY_PWM, MAX_VELOCITY_PWM değerinden büyük olamaz.',
    });
  }

  if (cfg.BASE_VELOCITY_PWM > 160) {
    warnings.push({
      field: 'BASE_VELOCITY_PWM',
      severity: 'warning',
      message: 'Kılavuz s.24 uyarısı: 160 üstü hızlarda kontrol kaybı ve çarpma hasarı riski yüksektir.',
    });
  }

  if (cfg.OFFLINE_DASH_COAST_MS < 140) {
    warnings.push({
      field: 'OFFLINE_DASH_COAST_MS',
      severity: 'warning',
      message: 'Pist 1 kesikli çizgi boşluğu (~55.7 mm) orta hızda ~160 ms sürer. 140 ms altı boşluk ortasında fren/arama tetikleyebilir.',
    });
  }

  if (cfg.OFFLINE_SEARCH_FIRST_MS >= cfg.OFFLINE_SEARCH_MAX_MS) {
    warnings.push({
      field: 'OFFLINE_SEARCH_FIRST_MS',
      severity: 'error',
      message: 'OFFLINE_SEARCH_FIRST_MS, toplam arama bütçesinden (OFFLINE_SEARCH_MAX_MS) küçük olmalıdır.',
    });
  }

  if (cfg.INTERSECTION_MAX_MS < 150) {
    warnings.push({
      field: 'INTERSECTION_MAX_MS',
      severity: 'warning',
      message: 'INTERSECTION_MAX_MS 150 ms altında ise gerçek kesişim geçişi erken kesilebilir.',
    });
  }

  if (cfg.KD < cfg.KP * 2) {
    warnings.push({
      field: 'KD',
      severity: 'info',
      message: 'KD/KP oranı düşük görünüyor; düz çizgide salınım (oscillation) oluşabilir (ATLAS referansı: KD ≈ 7×KP).',
    });
  }

  return warnings;
}

export function generateAtlasDefinesSnippet(cfg: AtlasConfig): string {
  return `// === VELOX DASHBOARD — ATLAS_Takim.ino Parametre Bloğu ===
// Hedef: ATLAS Rev 1.4.3 (ATmega328P-AU, 16x QRE1113GR, BTN9960LV)

#define MOTOR_L_SIGN ${cfg.MOTOR_L_SIGN === 1 ? 'NOT_INVERTED' : 'INVERTED'}
#define MOTOR_R_SIGN ${cfg.MOTOR_R_SIGN === 1 ? 'NOT_INVERTED' : 'INVERTED'}

#define KP ${cfg.KP.toFixed(4)}f
#define KD ${cfg.KD.toFixed(4)}f

#define BASE_VELOCITY_PWM ${Math.round(cfg.BASE_VELOCITY_PWM)}
#define MIN_VELOCITY_PWM ${Math.round(cfg.MIN_VELOCITY_PWM)}
#define MAX_VELOCITY_PWM ${Math.round(cfg.MAX_VELOCITY_PWM)}
#define VELOCITY_PWM_STEP ${Math.round(cfg.VELOCITY_PWM_STEP)}

#define IMPELLER_PWM ${Math.round(cfg.IMPELLER_PWM)}

#define RUN_VELOCITY_RAMP_TIME_MS ${Math.round(cfg.RUN_VELOCITY_RAMP_TIME_MS)}
#define RUN_IMPELLER_RAMP_TIME_MS ${Math.round(cfg.RUN_IMPELLER_RAMP_TIME_MS)}

#define CONTROL_LOOP_PERIOD_US ${Math.round(cfg.CONTROL_LOOP_PERIOD_US)}
#define STOP_BRAKE_TIME_MS ${Math.round(cfg.STOP_BRAKE_TIME_MS)}
#define CONTROL_MAX_PWM_FORWARD ${Math.round(cfg.CONTROL_MAX_PWM_FORWARD)}
#define CONTROL_MAX_PWM_BACKWARD (${Math.round(cfg.CONTROL_MAX_PWM_BACKWARD)})
#define SENSORS_THRESHOLD_PCT ${Math.round(cfg.SENSORS_THRESHOLD_PCT)}

#define START_SIGNAL_CONFIRM_MS ${Math.round(cfg.START_SIGNAL_CONFIRM_MS)}
#define STOP_SIGNAL_CONFIRM_MS ${Math.round(cfg.STOP_SIGNAL_CONFIRM_MS)}

#define OFFLINE_DASH_CENTER_BAND ${Math.round(cfg.OFFLINE_DASH_CENTER_BAND)}
#define OFFLINE_DASH_STEER_MAX ${Math.round(cfg.OFFLINE_DASH_STEER_MAX)}
#define OFFLINE_GAP_BRIDGE_MS ${Math.round(cfg.OFFLINE_GAP_BRIDGE_MS)}
#define OFFLINE_DASH_COAST_MS ${Math.round(cfg.OFFLINE_DASH_COAST_MS)}
#define OFFLINE_DASH_REACQUIRE_BAND ${Math.round(cfg.OFFLINE_DASH_REACQUIRE_BAND)}
#define OFFLINE_MIN_CONFIRM_LOOPS ${Math.round(cfg.OFFLINE_MIN_CONFIRM_LOOPS)}
#define OFFLINE_DASH_SIDE_CONFIRM_MS ${Math.round(cfg.OFFLINE_DASH_SIDE_CONFIRM_MS)}
#define REACQUIRE_DAMP_MS ${Math.round(cfg.REACQUIRE_DAMP_MS)}
#define REACQUIRE_STEER_CLAMP ${Math.round(cfg.REACQUIRE_STEER_CLAMP)}
#define OFFLINE_SEARCH_PWM ${Math.round(cfg.OFFLINE_SEARCH_PWM)}
#define OFFLINE_SEARCH_FIRST_MS ${Math.round(cfg.OFFLINE_SEARCH_FIRST_MS)}
#define OFFLINE_SEARCH_MAX_MS ${Math.round(cfg.OFFLINE_SEARCH_MAX_MS)}
#define OFFLINE_SEARCH_TRACK_MS ${Math.round(cfg.OFFLINE_SEARCH_TRACK_MS)}
#define OFFLINE_FAILSAFE_MS ${Math.round(cfg.OFFLINE_FAILSAFE_MS)}

#define INTERSECTION_HOLD_TIME_MS ${Math.round(cfg.INTERSECTION_HOLD_TIME_MS)}
#define INTERSECTION_MAX_MS ${Math.round(cfg.INTERSECTION_MAX_MS)}
#define CAL_MIN_CONTRAST ${Math.round(cfg.CAL_MIN_CONTRAST)}
`;
}
