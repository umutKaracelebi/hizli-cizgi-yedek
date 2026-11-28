import type {
  EepromCalibrationData,
  EepromLogDecoded,
  EepromMode,
  EepromPositionSample,
  EepromPowerSample,
  EepromSensorFrame,
} from './types.ts';

export const EEPROM_SIZE = 1024;
export const EEPROM_HEADER_OFFSET_DATA = 12;

export const EEPROM_MODE_NAMES: Record<number, string> = {
  0: 'RAW SENSORS (Ham 16 Kanal)',
  1: 'CALIBRATED SENSORS (Kalibre 16 Kanal)',
  2: 'CALIBRATION (MAX / MIN / TH)',
  3: 'LINE POSITION (Çizgi Konum İzi)',
  4: 'IMPELLER / POWER (Tribün & ADC6/7)',
  5: 'VELOX RUN TELEMETRY (Koşu Özeti)',
};

export function computeWeightedLinePosition(sensors: number[]): {
  position: number;
  onLine: boolean;
  activeCount: number;
} {
  let wtd = 0;
  let sum = 0;
  let activeCount = 0;
  for (let i = 0; i < 16; i++) {
    const v = sensors[i] ?? 0;
    if (v > 0) {
      activeCount++;
      wtd += v * i * 1000;
      sum += v;
    }
  }
  return {
    position: sum > 0 ? Math.round(wtd / sum) : 0,
    onLine: activeCount > 0,
    activeCount,
  };
}

export function decodeAtlasEeprom(
  bytesInput: Uint8Array | number[],
  sourceName = 'atlas_log.bin',
  minContrastThreshold = 30
): EepromLogDecoded {
  const bytes = bytesInput instanceof Uint8Array ? bytesInput : Uint8Array.from(bytesInput);
  const rawHex: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    rawHex.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
  }

  const magic =
    bytes.length >= 4
      ? String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
      : '';
  const valid = magic === 'ATLS' && bytes.length >= EEPROM_HEADER_OFFSET_DATA;

  const version = valid ? bytes[4] : 0;
  const mode = valid ? bytes[5] : 255;
  const rawCount = valid ? bytes[6] : 0;
  const recordLength = valid ? bytes[7] : 0;
  const flags = valid ? bytes[8] : 0;
  const periodMs = valid ? bytes[9] + (bytes[10] << 8) : 0;
  const reserved = valid ? bytes[11] : 0;

  const maxRecords =
    valid && recordLength > 0
      ? Math.floor((bytes.length - EEPROM_HEADER_OFFSET_DATA) / recordLength)
      : 0;
  const count = Math.min(rawCount, maxRecords);

  const decoded: EepromLogDecoded = {
    sourceName,
    timestamp: new Date().toISOString(),
    sizeBytes: bytes.length,
    rawHex,
    header: {
      magic,
      valid: valid && count > 0,
      version,
      mode,
      modeName: EEPROM_MODE_NAMES[mode] ?? `BİLİNMEYEN MOD (${mode})`,
      count,
      recordLength,
      flags,
      invertSensorReads: (flags & 1) === 1,
      periodMs,
      reserved,
    },
  };

  if (!decoded.header.valid || recordLength === 0) {
    return decoded;
  }

  if (mode === 0 || mode === 1) {
    const frames: EepromSensorFrame[] = [];
    for (let i = 0; i < count; i++) {
      const base = EEPROM_HEADER_OFFSET_DATA + i * recordLength;
      const sensors: number[] = [];
      for (let s = 0; s < 16; s++) {
        sensors.push(bytes[base + s] ?? 0);
      }
      const posInfo = computeWeightedLinePosition(sensors);
      frames.push({
        index: i,
        tMs: i * periodMs,
        sensors,
        position: posInfo.position,
        onLine: posInfo.onLine,
        activeCount: posInfo.activeCount,
      });
    }
    decoded.sensorFrames = frames;
  } else if (mode === 2) {
    const max: number[] = [];
    const min: number[] = [];
    const threshold: number[] = [];
    const contrast: number[] = [];
    const weakChannels: number[] = [];
    for (let s = 0; s < 16; s++) {
      const mx = bytes[EEPROM_HEADER_OFFSET_DATA + s] ?? 0;
      const mn = bytes[EEPROM_HEADER_OFFSET_DATA + 16 + s] ?? 0;
      const th = bytes[EEPROM_HEADER_OFFSET_DATA + 32 + s] ?? 0;
      const c = mx - mn;
      max.push(mx);
      min.push(mn);
      threshold.push(th);
      contrast.push(c);
      if (c < minContrastThreshold) weakChannels.push(s);
    }
    const cal: EepromCalibrationData = {
      max,
      min,
      threshold,
      contrast,
      minContrast: Math.min(...contrast),
      isValid: weakChannels.length === 0,
      weakChannels,
    };
    decoded.calibration = cal;
  } else if (mode === 3) {
    const positionSamples: EepromPositionSample[] = [];
    for (let i = 0; i < count; i++) {
      const base = EEPROM_HEADER_OFFSET_DATA + i * recordLength;
      const position = (bytes[base] ?? 0) + ((bytes[base + 1] ?? 0) << 8);
      const onLine = ((bytes[base + 2] ?? 0) & 1) === 1;
      positionSamples.push({
        index: i,
        tMs: i * periodMs,
        position,
        error: position - 7500,
        onLine,
      });
    }
    decoded.positionSamples = positionSamples;
  } else if (mode === 4) {
    const powerSamples: EepromPowerSample[] = [];
    let onSamples = 0;
    let offSamples = 0;
    let adc6OnMin = 255;
    let adc6OnMax = 0;
    let adc7OnMin = 255;
    let adc7OnMax = 0;
    let adc6OffSum = 0;
    let adc7OffSum = 0;

    for (let i = 0; i < count; i++) {
      const base = EEPROM_HEADER_OFFSET_DATA + i * recordLength;
      const pwm = bytes[base] ?? 0;
      const adc6 = bytes[base + 1] ?? 0;
      const adc7 = bytes[base + 2] ?? 0;
      powerSamples.push({ index: i, tMs: i * periodMs, pwm, adc6, adc7 });
      if (pwm > 0) {
        onSamples++;
        if (adc6 < adc6OnMin) adc6OnMin = adc6;
        if (adc6 > adc6OnMax) adc6OnMax = adc6;
        if (adc7 < adc7OnMin) adc7OnMin = adc7;
        if (adc7 > adc7OnMax) adc7OnMax = adc7;
      } else {
        offSamples++;
        adc6OffSum += adc6;
        adc7OffSum += adc7;
      }
    }

    const adc6OffAvg = offSamples > 0 ? adc6OffSum / offSamples : adc6OnMax || 200;
    const adc7OffAvg = offSamples > 0 ? adc7OffSum / offSamples : adc7OnMax || 195;
    const adc6SagPct =
      onSamples > 0 && adc6OffAvg > 0
        ? Math.max(0, ((adc6OffAvg - adc6OnMin) / adc6OffAvg) * 100)
        : 0;
    const adc7SagPct =
      onSamples > 0 && adc7OffAvg > 0
        ? Math.max(0, ((adc7OffAvg - adc7OnMin) / adc7OffAvg) * 100)
        : 0;

    decoded.powerSamples = powerSamples;
    decoded.powerSummary = {
      onSamples,
      offSamples,
      adc6OnMin: onSamples > 0 ? adc6OnMin : 0,
      adc6OnMax: onSamples > 0 ? adc6OnMax : 0,
      adc6OffAvg: Math.round(adc6OffAvg * 10) / 10,
      adc7OnMin: onSamples > 0 ? adc7OnMin : 0,
      adc7OnMax: onSamples > 0 ? adc7OnMax : 0,
      adc7OffAvg: Math.round(adc7OffAvg * 10) / 10,
      adc6SagPct: Math.round(adc6SagPct * 10) / 10,
      adc7SagPct: Math.round(adc7SagPct * 10) / 10,
    };
  }

  return decoded;
}

/**
 * Generates realistic, binary-exact ATLS v1 1024-byte EEPROM dumps matching TraceMode.ino
 * so users can test USBasp EEPROM decoding, Sensor Bar playback, Power Sag analysis,
 * and Trace Analyzer immediately even without hardware connected.
 */
export function generateSampleEepromBin(mode: EepromMode): Uint8Array {
  const buf = new Uint8Array(EEPROM_SIZE);
  buf.fill(0xff);

  // Header magic 'A' 'T' 'L' 'S'
  buf[0] = 65; // A
  buf[1] = 84; // T
  buf[2] = 76; // L
  buf[3] = 83; // S
  buf[4] = 1; // version
  buf[5] = mode;
  buf[8] = 1; // invertSensorReads = 1 (black line on white dekota, SW2 mode)
  buf[11] = 0;

  if (mode === 0 || mode === 1) {
    const count = 63;
    const periodMs = 50;
    buf[6] = count;
    buf[7] = 16;
    buf[9] = periodMs & 0xff;
    buf[10] = (periodMs >> 8) & 0xff;

    for (let i = 0; i < count; i++) {
      // Simulate black line sweeping smoothly from S2 -> S13 -> S7 with a brief dashed gap around frame 42..45
      const t = i / (count - 1);
      const isGap = i >= 41 && i <= 44;
      const center = 7.5 + 5.2 * Math.sin(t * Math.PI * 2.1);
      for (let s = 0; s < 16; s++) {
        const d = Math.abs(s - center);
        let val = 0;
        if (mode === 0) {
          // Raw inverted values: white ~ 22-35, black line ~ 210-238
          const baseNoise = 24 + ((s * 7 + i * 3) % 9);
          const lineSignal = isGap ? 0 : Math.round(205 * Math.exp(-(d * d) / 1.45));
          val = Math.min(255, baseNoise + lineSignal);
        } else {
          // Calibrated values: 0 outside line, 0..255 on line
          val = isGap ? 0 : Math.max(0, Math.min(255, Math.round(255 * Math.exp(-(d * d) / 1.35) - 22)));
          if (val < 18) val = 0;
        }
        buf[EEPROM_HEADER_OFFSET_DATA + i * 16 + s] = val;
      }
    }
  } else if (mode === 2) {
    buf[6] = 1;
    buf[7] = 48;
    buf[9] = 0;
    buf[10] = 0;
    for (let s = 0; s < 16; s++) {
      // Realistic QRE1113GR calibration curve (slightly dimmer on edges S0/S15)
      const edgeFalloff = Math.round(Math.abs(s - 7.5) * 2.2);
      const mx = Math.max(185, 236 - edgeFalloff - (s % 3) * 3);
      const mn = 19 + (s % 4) * 3 + Math.round(edgeFalloff * 0.6);
      const th = Math.round((mx - mn) * 0.5 + mn);
      buf[EEPROM_HEADER_OFFSET_DATA + s] = mx;
      buf[EEPROM_HEADER_OFFSET_DATA + 16 + s] = mn;
      buf[EEPROM_HEADER_OFFSET_DATA + 32 + s] = th;
    }
  } else if (mode === 3) {
    // 250 samples x 10 ms = 2.5 seconds realistic Pist 1 run segment (straight -> dashed gap -> 90° corner -> zigzag)
    const count = 250;
    const periodMs = 10;
    buf[6] = count;
    buf[7] = 3;
    buf[9] = periodMs & 0xff;
    buf[10] = (periodMs >> 8) & 0xff;

    for (let i = 0; i < count; i++) {
      let pos = 7500;
      let onLine = 1;
      if (i < 45) {
        // Launch + gentle weave
        pos = 7500 + Math.round(420 * Math.sin(i * 0.25));
      } else if (i >= 45 && i < 61) {
        // Dashed line white gap (~160 ms)
        pos = 0;
        onLine = 0;
      } else if (i >= 61 && i < 82) {
        // Reacquire damping
        const k = i - 61;
        pos = 7500 + Math.round(1350 * Math.exp(-k * 0.18) * Math.sin(k * 0.55));
      } else if (i >= 82 && i < 120) {
        // Sweeping right bend
        pos = 7500 + Math.round(2800 * Math.sin(((i - 82) / 38) * Math.PI));
      } else if (i >= 120 && i < 155) {
        // Problematic 90-deg corner (pist1sorunluyer.png)
        const k = i - 120;
        if (k >= 12 && k <= 16) {
          pos = 0;
          onLine = 0;
        } else {
          pos = 7500 - Math.round(5200 * Math.sin((k / 35) * Math.PI));
        }
      } else if (i >= 155 && i < 225) {
        // Left 90-deg zigzag series (4 sharp alternating peaks)
        const k = i - 155;
        pos = 7500 + Math.round(4600 * Math.sin(k * 0.36) * (0.85 + 0.15 * Math.cos(k * 0.12)));
      } else {
        // Recovery straight
        const k = i - 225;
        pos = 7500 + Math.round(700 * Math.exp(-k * 0.15) * Math.cos(k * 0.5));
      }
      pos = onLine ? Math.max(100, Math.min(14900, pos)) : 0;
      const base = EEPROM_HEADER_OFFSET_DATA + i * 3;
      buf[base] = pos & 0xff;
      buf[base + 1] = (pos >> 8) & 0xff;
      buf[base + 2] = onLine;
    }
  } else if (mode === 4) {
    // 220 samples x 20 ms = 4.4 s Impeller 4-stage ramp test (0 -> 50 -> 100 -> 150 -> 200 -> 0)
    const count = 220;
    const periodMs = 20;
    buf[6] = count;
    buf[7] = 3;
    buf[9] = periodMs & 0xff;
    buf[10] = (periodMs >> 8) & 0xff;

    for (let i = 0; i < count; i++) {
      let pwm = 0;
      if (i >= 15 && i < 55) pwm = Math.min(50, Math.round(((i - 15) / 15) * 50));
      else if (i >= 55 && i < 95) pwm = Math.min(100, 50 + Math.round(((i - 55) / 15) * 50));
      else if (i >= 95 && i < 135) pwm = Math.min(150, 100 + Math.round(((i - 95) / 15) * 50));
      else if (i >= 135 && i < 190) pwm = Math.min(200, 150 + Math.round(((i - 135) / 18) * 50));
      else pwm = 0;

      // Realistic 2S 300mAh LiPo voltage sag under Coreless 1023 suction load
      const loadRatio = pwm / 200;
      const ripple = Math.round(Math.sin(i * 0.9) * 1.4);
      const adc6 = Math.max(140, Math.min(255, Math.round(214 - loadRatio * 23 + ripple)));
      const adc7 = Math.max(130, Math.min(255, Math.round(198 - loadRatio * 26 - ripple)));

      const base = EEPROM_HEADER_OFFSET_DATA + i * 3;
      buf[base] = pwm;
      buf[base + 1] = adc6;
      buf[base + 2] = adc7;
    }
  }

  return buf;
}

/**
 * Parses pasted serial text (Barrera.ino style `SENS_16,...`, ATLAS_Debug tab-separated 16 values,
 * or CSV trace lines `t_ms,error,pd` / `index;t_ms;position;pos_1000;on_line`).
 */
export function parseSerialOrCsvSensors(text: string): EepromSensorFrame[] {
  const frames: EepromSensorFrame[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Format 1: SENS_16,221,217,...
    let cleaned = line.replace(/^SENS_\d+[,;\s]+/i, '');
    const nums = cleaned
      .split(/[,;\t\s]+/)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n));

    if (nums.length >= 16) {
      // If 18 cols (#;t_ms;S0..S15), skip first 2
      const startIdx = nums.length >= 18 ? 2 : 0;
      const sensors = nums.slice(startIdx, startIdx + 16).map((v) => Math.max(0, Math.min(255, Math.round(v))));
      const posInfo = computeWeightedLinePosition(sensors);
      frames.push({
        index: frames.length,
        tMs: nums.length >= 18 ? nums[1] : frames.length * 50,
        sensors,
        position: posInfo.position,
        onLine: posInfo.onLine,
        activeCount: posInfo.activeCount,
      });
    }
  }

  return frames;
}

export function parseSerialOrCsvPositionTrace(
  text: string,
  defaultPeriodMs = 10
): EepromPositionSample[] {
  const samples: EepromPositionSample[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Skip header lines
    if (/^[#a-zA-Z]/.test(line) && !/^[a-zA-Z]+_/.test(line)) continue;

    // Barrera.ino style: `0,error_-1800,pd_-1800` or `1,-1800,-500`
    const barreraMatch = line.match(/error[_\s:=]+(-?\d+)/i);
    if (barreraMatch) {
      const err = Number(barreraMatch[1]);
      const pos = Math.max(0, Math.min(15000, 7500 + err));
      samples.push({
        index: samples.length,
        tMs: samples.length * defaultPeriodMs,
        position: pos,
        error: err,
        onLine: Math.abs(err) < 7450,
      });
      continue;
    }

    const parts = line.split(/[,;\t\s]+/).map((p) => Number(p.replace(',', '.')));
    if (parts.some((n) => !Number.isFinite(n))) continue;

    if (parts.length >= 5) {
      // dump_eeprom.ps1 CSV: #;t_ms;position;position_1000;on_line
      const position = parts[2];
      const onLine = parts[4] >= 1;
      samples.push({
        index: samples.length,
        tMs: parts[1],
        position,
        error: onLine ? position - 7500 : 0,
        onLine,
      });
    } else if (parts.length === 3) {
      // t_ms, position, on_line OR index, error, pd
      const isPosScale = parts[1] > 7500 || (parts[1] >= 0 && parts[2] <= 1);
      const pos = isPosScale ? parts[1] : 7500 + parts[1];
      const onLine = isPosScale ? parts[2] >= 1 : true;
      samples.push({
        index: samples.length,
        tMs: parts[0],
        position: pos,
        error: onLine ? pos - 7500 : 0,
        onLine,
      });
    } else if (parts.length === 2) {
      // index, error (or t_ms, error)
      const val = parts[1];
      const isError = val < 0 || Math.abs(val) <= 7500;
      const pos = isError ? 7500 + val : val;
      samples.push({
        index: samples.length,
        tMs: samples.length * defaultPeriodMs,
        position: pos,
        error: pos - 7500,
        onLine: pos > 0 && pos < 15000,
      });
    }
  }

  return samples;
}
