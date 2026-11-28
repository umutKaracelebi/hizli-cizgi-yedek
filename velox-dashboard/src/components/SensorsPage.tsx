import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle,
  Pause,
  Play,
  TerminalWindow,
  Usb,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  computeWeightedLinePosition,
  generateSampleEepromBin,
  decodeAtlasEeprom,
  parseSerialOrCsvSensors,
} from '../../shared/eepromDecoder.ts';
import type {
  AtlasConfig,
  EepromCalibrationData,
  EepromLogDecoded,
  EepromMode,
  EepromSensorFrame,
} from '../../shared/types.ts';

interface SensorsPageProps {
  config: AtlasConfig;
  activeEeprom: EepromLogDecoded | null;
  onReadUsbAsp: () => void;
  onLoadSampleEeprom: (mode: EepromMode) => void;
  isBusyUsbAsp: boolean;
}

const DEFAULT_SERIAL_PASTE = `SENS_16,28,31,34,42,118,236,244,185,62,32,29,27,28,30,31,26
SENS_16,27,30,33,38,76,198,249,224,104,35,30,28,29,31,30,27
SENS_16,28,29,31,35,44,122,232,248,186,58,31,28,27,30,31,26
SENS_16,29,30,32,33,35,64,178,246,238,120,38,29,28,30,32,27`;

export function SensorsPage({
  config,
  activeEeprom,
  onReadUsbAsp,
  onLoadSampleEeprom,
  isBusyUsbAsp,
}: SensorsPageProps) {
  const defaultFrames = useMemo(() => {
    const sampleBin = generateSampleEepromBin(1);
    return decodeAtlasEeprom(sampleBin, 'ornek_kalibre_sensor.bin', config.CAL_MIN_CONTRAST)
      .sensorFrames ?? [];
  }, [config.CAL_MIN_CONTRAST]);

  const defaultCalibration = useMemo(() => {
    const sampleBin = generateSampleEepromBin(2);
    return decodeAtlasEeprom(sampleBin, 'ornek_kalibrasyon.bin', config.CAL_MIN_CONTRAST)
      .calibration!;
  }, [config.CAL_MIN_CONTRAST]);

  const [customFrames, setCustomFrames] = useState<EepromSensorFrame[] | null>(null);
  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [playSpeed, setPlaySpeed] = useState(1);
  const [invertMode, setInvertMode] = useState(true); // true = SW2 black line on white
  const [serialInput, setSerialInput] = useState(DEFAULT_SERIAL_PASTE);
  const [showCalOverlay, setShowCalOverlay] = useState(true);

  const frames: EepromSensorFrame[] = useMemo(() => {
    if (customFrames && customFrames.length > 0) return customFrames;
    if (activeEeprom?.sensorFrames && activeEeprom.sensorFrames.length > 0) {
      return activeEeprom.sensorFrames;
    }
    return defaultFrames;
  }, [customFrames, activeEeprom, defaultFrames]);

  const calibration: EepromCalibrationData = useMemo(() => {
    if (activeEeprom?.calibration) return activeEeprom.calibration;
    // If Mode 0 raw frames are loaded, compute observed MAX/MIN across frames
    if (activeEeprom?.header.mode === 0 && activeEeprom.sensorFrames?.length) {
      const mx = new Array<number>(16).fill(0);
      const mn = new Array<number>(16).fill(255);
      for (const fr of activeEeprom.sensorFrames) {
        for (let s = 0; s < 16; s++) {
          if (fr.sensors[s] > mx[s]) mx[s] = fr.sensors[s];
          if (fr.sensors[s] < mn[s]) mn[s] = fr.sensors[s];
        }
      }
      const th = mx.map((m, i) => Math.round((m - mn[i]) * (config.SENSORS_THRESHOLD_PCT / 100) + mn[i]));
      const contrast = mx.map((m, i) => m - mn[i]);
      const weak = contrast.map((c, i) => (c < config.CAL_MIN_CONTRAST ? i : -1)).filter((i) => i >= 0);
      return {
        max: mx,
        min: mn,
        threshold: th,
        contrast,
        minContrast: Math.min(...contrast),
        isValid: weak.length === 0,
        weakChannels: weak,
      };
    }
    return defaultCalibration;
  }, [activeEeprom, config.CAL_MIN_CONTRAST, config.SENSORS_THRESHOLD_PCT, defaultCalibration]);

  useEffect(() => {
    setFrameIndex(0);
  }, [frames]);

  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const period = Math.max(25, Math.round(70 / playSpeed));
    const timer = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % frames.length);
    }, period);
    return () => window.clearInterval(timer);
  }, [isPlaying, playSpeed, frames.length]);

  const currentFrame = frames[Math.min(frameIndex, Math.max(0, frames.length - 1))] ?? {
    index: 0,
    tMs: 0,
    sensors: new Array(16).fill(0),
  };

  const displaySensors = currentFrame.sensors.map((v) => (invertMode ? v : 255 - v));
  const posInfo = computeWeightedLinePosition(displaySensors);
  const errorVal = posInfo.onLine ? posInfo.position - 7500 : 0;

  // Exact RunControl.ino intersection flags preview
  const leftWing = displaySensors[0] > 40 || displaySensors[1] > 40 || displaySensors[2] > 40;
  const rightWing = displaySensors[13] > 40 || displaySensors[14] > 40 || displaySensors[15] > 40;
  const bothWings = leftWing && rightWing && posInfo.activeCount >= 4;

  const handleParseSerial = () => {
    const parsed = parseSerialOrCsvSensors(serialInput);
    if (parsed.length > 0) {
      setCustomFrames(parsed);
      setFrameIndex(0);
      setIsPlaying(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">Sensörler — 16× QRE1113GR Bar Teşhisi</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Analog MUX (PORTC 0..3 → ADC4, 8-bit 0..255) · 120 mm sensör barı · 0..15000 ağırlıklı konum
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setInvertMode((v) => !v)}
            className="px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-mono text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            Mod: {invertMode ? 'SW2 · Siyah Çizgi (Beyaz Zemin)' : 'SW1 · Beyaz Çizgi (Ters)'}
          </button>
          <button
            onClick={() => {
              setCustomFrames(null);
              onLoadSampleEeprom(1);
            }}
            className="px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-medium text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            Örnek Sensör İzi
          </button>
          <button
            onClick={() => {
              setCustomFrames(null);
              onLoadSampleEeprom(2);
            }}
            className="px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-medium text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            Örnek Kalibrasyon (MAX/MIN/TH)
          </button>
          <button
            onClick={onReadUsbAsp}
            disabled={isBusyUsbAsp}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-semibold hover:bg-[#2ef0d9] cursor-pointer disabled:opacity-50"
          >
            <Usb size={15} weight="bold" />
            <span>USBasp Oku</span>
          </button>
        </div>
      </div>

      {/* Main Barrera-Inspired 16-Channel Bar Chart */}
      <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-mono uppercase tracking-wider text-slate-400">
              Sensör Barı (S0 Sol — S15 Sağ · 0..255)
            </div>
            <div className="text-xs text-slate-500 mt-0.5 font-mono">
              Kare #{currentFrame.index + 1}/{frames.length} · t = {currentFrame.tMs} ms · Aktif Sensör: {posInfo.activeCount}/16
              {bothWings ? ' · [KESİŞİM ALGILANDI]' : ''}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={showCalOverlay}
                onChange={(e) => setShowCalOverlay(e.target.checked)}
                className="accent-[#14e0c8]"
              />
              <span>Eşik (TH) & MAX/MIN Çizgisi</span>
            </label>
            <div className="px-2.5 py-1 rounded bg-[#090d12] border border-[#222e3d] text-xs font-mono tabular-nums">
              Konum: <span className="text-[#14e0c8] font-semibold">{posInfo.onLine ? posInfo.position : 'OFFLINE'}</span>
              <span className="text-slate-500 ml-2">Hata: {posInfo.onLine ? (errorVal >= 0 ? `+${errorVal}` : errorVal) : '—'}</span>
            </div>
          </div>
        </div>

        {/* 16 Vertical Bars */}
        <div className="bg-[#090d12] border border-[#1d2836] rounded-lg p-4 pt-6">
          <div className="grid grid-cols-16 gap-1.5 sm:gap-2 items-end h-56 relative">
            {/* Horizontal grid lines */}
            {[25, 50, 75, 100].map((pct) => (
              <div
                key={pct}
                className="absolute left-0 right-0 border-t border-dashed border-[#1c2633] pointer-events-none"
                style={{ bottom: `${pct}%` }}
              />
            ))}

            {displaySensors.map((val, idx) => {
              const heightPct = Math.max(2, (val / 255) * 100);
              const thPct = (calibration.threshold[idx] / 255) * 100;
              const isWeak = calibration.contrast[idx] < config.CAL_MIN_CONTRAST;
              const isActive = val > 25;
              return (
                <div key={idx} className="h-full flex flex-col justify-end items-center relative group">
                  <span className="text-[10px] font-mono text-slate-500 mb-1 hidden sm:block">
                    S{idx}
                  </span>
                  <div className="w-full flex-1 bg-[#111822] rounded-t-sm relative overflow-hidden flex items-end border border-[#1a2433]">
                    {showCalOverlay && (
                      <div
                        className="absolute left-0 right-0 border-t-2 border-amber-400/75 z-10 pointer-events-none"
                        style={{ bottom: `${thPct}%` }}
                        title={`TH: ${calibration.threshold[idx]}`}
                      />
                    )}
                    <div
                      className={`w-full transition-all duration-75 rounded-t-sm ${
                        isWeak
                          ? 'bg-red-500/80'
                          : isActive
                            ? 'bg-gradient-to-t from-[#0ca895] to-[#14e0c8]'
                            : 'bg-[#1b3a3a]'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-slate-300 tabular-nums mt-1.5">
                    {val}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Line Position Centroid Slider Visualization */}
          <div className="mt-4 pt-3 border-t border-[#1a2433]">
            <div className="flex justify-between text-[10px] font-mono text-slate-500 mb-1">
              <span>0 (En Sol · S0)</span>
              <span>7500 (Merkez · 0 mm)</span>
              <span>15000 (En Sağ · S15)</span>
            </div>
            <div className="h-3 bg-[#111822] rounded-full relative border border-[#222e3d]">
              <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-slate-500/60" />
              {posInfo.onLine ? (
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-[#14e0c8] border-2 border-[#090d12] shadow-[0_0_12px_rgba(20,224,200,0.8)] transition-all duration-75"
                  style={{ left: `${(posInfo.position / 15000) * 100}%` }}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-[10px] font-mono text-red-400">
                  ÇİZGİ ALGILANMADI (OFFLINE)
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Playback Controls */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => setIsPlaying((p) => !p)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2b3b4e] hover:border-[#14e0c8] text-xs font-medium text-white cursor-pointer"
          >
            {isPlaying ? <Pause size={14} weight="bold" /> : <Play size={14} weight="bold" />}
            <span>{isPlaying ? 'Duraklat' : 'Oynat'}</span>
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0, frames.length - 1)}
            value={frameIndex}
            onChange={(e) => {
              setIsPlaying(false);
              setFrameIndex(Number(e.target.value));
            }}
            className="flex-1 min-w-[160px]"
          />
          <div className="flex items-center gap-1">
            {[0.5, 1, 2].map((sp) => (
              <button
                key={sp}
                onClick={() => setPlaySpeed(sp)}
                className={`px-2 py-1 rounded text-[11px] font-mono cursor-pointer ${
                  playSpeed === sp
                    ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                    : 'bg-[#161f2b] text-slate-300'
                }`}
              >
                {sp}×
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Split: Contrast Calibration Diagnostic + Serial/CSV Paste Monitor */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Contrast Diagnostic */}
        <div className="xl:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {calibration.isValid ? (
                <CheckCircle size={18} weight="bold" className="text-emerald-400" />
              ) : (
                <WarningCircle size={18} weight="bold" className="text-red-400" />
              )}
              <h2 className="text-sm font-semibold text-white">
                Kontrast & Kalibrasyon Teşhisi (<code className="font-mono text-[#14e0c8] text-xs">calibrationValid()</code>)
              </h2>
            </div>
            <span
              className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                calibration.isValid
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/35 text-red-300'
              }`}
            >
              {calibration.isValid
                ? `GEÇERLİ · Min Kontrast: ${calibration.minContrast} (≥ ${config.CAL_MIN_CONTRAST})`
                : `BAŞARISIZ · Zayıf Kanal: ${calibration.weakChannels.map((c) => `S${c}`).join(', ')}`}
            </span>
          </div>

          <p className="text-xs text-slate-400">
            ATLAS_Takim firmware'i her 16 kanalda <code className="font-mono text-slate-200">MAX - MIN ≥ {config.CAL_MIN_CONTRAST}</code> şartı arar.
            Kontrast düşükse LED0/LED1 hızlı çakar ve robot güvenle kilitlenir.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono text-center border-collapse">
              <thead>
                <tr className="border-b border-[#222e3d] text-slate-500">
                  <th className="py-1.5 text-left pr-2">Metrik</th>
                  {Array.from({ length: 16 }).map((_, i) => (
                    <th key={i} className="py-1.5 px-1">
                      S{i}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2433] tabular-nums">
                <tr>
                  <td className="py-1.5 text-left pr-2 text-emerald-400">MAX</td>
                  {calibration.max.map((v, i) => (
                    <td key={i} className="py-1.5 px-1 text-slate-200">{v}</td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 text-left pr-2 text-sky-400">MIN</td>
                  {calibration.min.map((v, i) => (
                    <td key={i} className="py-1.5 px-1 text-slate-400">{v}</td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 text-left pr-2 text-amber-400">TH</td>
                  {calibration.threshold.map((v, i) => (
                    <td key={i} className="py-1.5 px-1 text-amber-200">{v}</td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 text-left pr-2 text-[#14e0c8]">Δ (Kontr.)</td>
                  {calibration.contrast.map((v, i) => (
                    <td
                      key={i}
                      className={`py-1.5 px-1 font-semibold ${
                        v < config.CAL_MIN_CONTRAST ? 'text-red-400 bg-red-500/10' : 'text-[#14e0c8]'
                      }`}
                    >
                      {v}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Serial / Raw Paste Monitor (Barrera.ino style) */}
        <div className="xl:col-span-5 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TerminalWindow size={17} weight="bold" className="text-[#14e0c8]" />
              <h2 className="text-sm font-semibold text-white">Seri / CSV Sensör Verisi İçe Aktar</h2>
            </div>
            <button
              onClick={handleParseSerial}
              className="px-2.5 py-1 rounded bg-[#14e0c8] text-[#071316] text-xs font-semibold hover:bg-[#2ef0d9] cursor-pointer"
            >
              Bara Aktar
            </button>
          </div>
          <p className="text-xs text-slate-400">
            CH340 (115200 baud) <code className="font-mono text-slate-200">ATLAS_Debug</code> tab-ayrımlı çıktısını, <code className="font-mono text-slate-200">dump_eeprom.ps1</code> CSV'sini
            veya <code className="font-mono text-slate-200">SENS_16,...</code> satırlarını doğrudan yapıştırın.
          </p>
          <textarea
            rows={5}
            value={serialInput}
            onChange={(e) => setSerialInput(e.target.value)}
            className="w-full bg-[#080b10] border border-[#222e3d] focus:border-[#14e0c8] outline-none rounded-md p-2.5 text-[11px] font-mono text-emerald-300"
          />
        </div>
      </div>
    </div>
  );
}
