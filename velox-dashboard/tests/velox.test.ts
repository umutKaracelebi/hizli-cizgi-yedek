import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATLAS_CONFIG,
  generateAtlasDefinesSnippet,
  validateAtlasConfig,
} from '../shared/atlasSpecs.ts';
import {
  decodeAtlasEeprom,
  generateSampleEepromBin,
  parseSerialOrCsvPositionTrace,
  parseSerialOrCsvSensors,
} from '../shared/eepromDecoder.ts';
import { analyzePositionTrace, runAtlasSimulation } from '../shared/simulator.ts';
import type { TrackDefinition } from '../shared/types.ts';

describe('ATLS v1 EEPROM Binary Decoder', () => {
  it('decodes Mode 0 & Mode 1 (16-channel sensor traces) with exact 1024B layout', () => {
    const rawBin = generateSampleEepromBin(0);
    expect(rawBin.length).toBe(1024);
    const dec0 = decodeAtlasEeprom(rawBin, 'test_mode0.bin');
    expect(dec0.header.valid).toBe(true);
    expect(dec0.header.magic).toBe('ATLS');
    expect(dec0.header.mode).toBe(0);
    expect(dec0.header.count).toBe(63);
    expect(dec0.sensorFrames?.length).toBe(63);
    expect(dec0.sensorFrames?.[0].sensors.length).toBe(16);

    const calBin = generateSampleEepromBin(1);
    const dec1 = decodeAtlasEeprom(calBin, 'test_mode1.bin');
    expect(dec1.header.mode).toBe(1);
    expect(dec1.sensorFrames?.some((f) => f.onLine)).toBe(true);
    expect(dec1.sensorFrames?.some((f) => !f.onLine)).toBe(true); // simulated dashed gap
  });

  it('decodes Mode 2 (Calibration MAX/MIN/TH) and validates CAL_MIN_CONTRAST', () => {
    const bin = generateSampleEepromBin(2);
    const dec = decodeAtlasEeprom(bin, 'test_cal.bin', 30);
    expect(dec.calibration).toBeDefined();
    expect(dec.calibration?.isValid).toBe(true);
    expect(dec.calibration?.minContrast).toBeGreaterThanOrEqual(30);

    // Corrupt S3 so MAX - MIN < 30
    bin[12 + 3] = 50;
    bin[12 + 16 + 3] = 40;
    const decFail = decodeAtlasEeprom(bin, 'test_cal_fail.bin', 30);
    expect(decFail.calibration?.isValid).toBe(false);
    expect(decFail.calibration?.weakChannels).toContain(3);
  });

  it('decodes Mode 3 (Line Position) and analyzes peaks + PD recomputation', () => {
    const bin = generateSampleEepromBin(3);
    const dec = decodeAtlasEeprom(bin, 'test_pos.bin');
    expect(dec.positionSamples?.length).toBe(250);
    const analysis = analyzePositionTrace(dec.positionSamples!, {
      kp: DEFAULT_ATLAS_CONFIG.KP,
      kd: DEFAULT_ATLAS_CONFIG.KD,
      basePwm: DEFAULT_ATLAS_CONFIG.BASE_VELOCITY_PWM,
    });
    expect(analysis.samples.length).toBe(250);
    expect(analysis.offLineExits).toBeGreaterThanOrEqual(2);
    expect(analysis.peaks.length).toBeGreaterThan(0);
    expect(analysis.onLinePct).toBeGreaterThan(70);
  });

  it('decodes Mode 4 (Impeller Power Sag ADC6/ADC7)', () => {
    const bin = generateSampleEepromBin(4);
    const dec = decodeAtlasEeprom(bin, 'test_imp.bin');
    expect(dec.powerSamples?.length).toBe(220);
    expect(dec.powerSummary).toBeDefined();
    expect(dec.powerSummary!.onSamples).toBeGreaterThan(100);
    expect(dec.powerSummary!.adc6SagPct).toBeGreaterThan(5);
  });

  it('parses Barrera.ino-style serial lines and CSV sensor dumps', () => {
    const sensorFrames = parseSerialOrCsvSensors(
      'SENS_16,20,25,30,180,245,210,40,20,20,20,20,20,20,20,20,20'
    );
    expect(sensorFrames.length).toBe(1);
    expect(sensorFrames[0].position).toBeGreaterThan(3000);
    expect(sensorFrames[0].position).toBeLessThan(5500);

    const posSamples = parseSerialOrCsvPositionTrace(
      '0,error_-1800,pd_-400\n1,error_2400,pd_650'
    );
    expect(posSamples.length).toBe(2);
    expect(posSamples[0].error).toBe(-1800);
    expect(posSamples[1].error).toBe(2400);
  });
});

describe('ATLAS 1.4.3 Config Validation & Code Generation', () => {
  it('passes default 27 Eyl Team Turquoise config with zero errors', () => {
    const warnings = validateAtlasConfig(DEFAULT_ATLAS_CONFIG);
    expect(warnings.filter((w) => w.severity === 'error').length).toBe(0);
  });

  it('flags unsafe IMPELLER_PWM > 215 and H3 MAX_VELOCITY_PWM headroom violation', () => {
    const warnings = validateAtlasConfig({
      ...DEFAULT_ATLAS_CONFIG,
      IMPELLER_PWM: 240,
      MAX_VELOCITY_PWM: 195,
    });
    expect(warnings.some((w) => w.field === 'IMPELLER_PWM' && w.severity === 'error')).toBe(true);
    expect(warnings.some((w) => w.field === 'MAX_VELOCITY_PWM')).toBe(true);
  });

  it('generates valid C++ #define snippet', () => {
    const code = generateAtlasDefinesSnippet(DEFAULT_ATLAS_CONFIG);
    expect(code).toContain('#define KP 0.0500f');
    expect(code).toContain('#define OFFLINE_DASH_COAST_MS 250');
  });
});

describe('ATLAS 1.4.3 2D Physics & RunControl.ino Simulation', () => {
  it('runs cleanly on Pist 1 (Fibonacci 200x280 cm) and tracks line + bridges dashed gaps', () => {
    const pist1Path = path.resolve(process.cwd(), 'data/tracks/pist-1-fibonacci.json');
    const pist1 = JSON.parse(fs.readFileSync(pist1Path, 'utf8')) as TrackDefinition;
    expect(pist1.polylines.length).toBeGreaterThan(20);

    const run = runAtlasSimulation(pist1, DEFAULT_ATLAS_CONFIG, {
      batteryVoltage: 8.2,
      maxSimTimeMs: 18000,
    });
    expect(run.frames.length).toBeGreaterThan(200);
    expect(run.distanceMm).toBeGreaterThan(2500);
    expect(run.onLinePct).toBeGreaterThan(60);
  });

  it('completes a full lap on Hızlı Oval & Şikan', () => {
    const ovalPath = path.resolve(process.cwd(), 'data/tracks/hizli-oval-sikan.json');
    const oval = JSON.parse(fs.readFileSync(ovalPath, 'utf8')) as TrackDefinition;

    const run = runAtlasSimulation(oval, {
      ...DEFAULT_ATLAS_CONFIG,
      BASE_VELOCITY_PWM: 110,
      KP: 0.055,
      KD: 0.38,
    });
    expect(run.completedLap).toBe(true);
    expect(run.lapTimeMs).toBeGreaterThan(2000);
    expect(run.onLinePct).toBeGreaterThan(90);
  });
});
