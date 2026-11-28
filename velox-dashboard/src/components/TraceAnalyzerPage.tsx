import { useMemo, useState } from 'react';
import {
  Pulse,
  DownloadSimple,
  Eye,
  MagnifyingGlassPlus,
  Usb,
  WarningOctagon,
} from '@phosphor-icons/react';
import {
  decodeAtlasEeprom,
  generateSampleEepromBin,
  parseSerialOrCsvPositionTrace,
} from '../../shared/eepromDecoder.ts';
import { analyzePositionTrace } from '../../shared/simulator.ts';
import type {
  AtlasConfig,
  EepromLogDecoded,
  EepromMode,
  EepromPositionSample,
  SimulationRunSummary,
} from '../../shared/types.ts';

interface TraceAnalyzerPageProps {
  config: AtlasConfig;
  activeEeprom: EepromLogDecoded | null;
  importedSimRun: SimulationRunSummary | null;
  onReadUsbAsp: () => void;
  onLoadSampleEeprom: (mode: EepromMode) => void;
  isBusyUsbAsp: boolean;
}

export function TraceAnalyzerPage({
  config,
  activeEeprom,
  importedSimRun,
  onReadUsbAsp,
  onLoadSampleEeprom,
  isBusyUsbAsp,
}: TraceAnalyzerPageProps) {
  const defaultSamples = useMemo(() => {
    const bin = generateSampleEepromBin(3);
    return decodeAtlasEeprom(bin, 'ornek_mode3_pist1_konum_izi.bin').positionSamples ?? [];
  }, []);

  const [sourceMode, setSourceMode] = useState<'auto' | 'pasted' | 'sim'>(
    importedSimRun ? 'sim' : 'auto'
  );
  const [pasteText, setPasteText] = useState(
    `0,error_-420,pd_-25\n1,error_-890,pd_-190\n2,error_-2100,pd_-530\n3,error_-4600,pd_-1000\n4,error_-3100,pd_370\n5,error_-1100,pd_640\n6,error_250,pd_485\n7,error_1800,pd_630\n8,error_3950,pd_950\n9,error_2100,pd_-540\n10,error_420,pd_-560`
  );
  const [pastedSamples, setPastedSamples] = useState<EepromPositionSample[]>([]);

  // Live what-if PD tuning sliders
  const [kp, setKp] = useState(config.KP);
  const [kd, setKd] = useState(config.KD);
  const [basePwm, setBasePwm] = useState(config.BASE_VELOCITY_PWM);
  const [errThreshold, setErrThreshold] = useState(3200);
  const [pdThreshold, setPdThreshold] = useState(210);

  // Series visibility toggles
  const [showError, setShowError] = useState(true);
  const [showPd, setShowPd] = useState(true);
  const [showMotors, setShowMotors] = useState(false);
  const [showPeaks, setShowPeaks] = useState(true);

  // Zoom window (0..1 normalized)
  const [zoomStart, setZoomStart] = useState(0);
  const [zoomEnd, setZoomEnd] = useState(1);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const rawInput = useMemo(() => {
    if (sourceMode === 'sim' && importedSimRun && importedSimRun.frames.length > 0) {
      return importedSimRun.frames;
    }
    if (sourceMode === 'pasted' && pastedSamples.length > 0) {
      return pastedSamples;
    }
    if (activeEeprom?.positionSamples && activeEeprom.positionSamples.length > 0) {
      return activeEeprom.positionSamples;
    }
    if (importedSimRun && importedSimRun.frames.length > 0) {
      return importedSimRun.frames;
    }
    return defaultSamples;
  }, [sourceMode, importedSimRun, pastedSamples, activeEeprom, defaultSamples]);

  const activeSourceLabel = useMemo(() => {
    if (sourceMode === 'sim' && importedSimRun) return `Simülasyon: ${importedSimRun.label}`;
    if (sourceMode === 'pasted' && pastedSamples.length > 0) return 'Yapıştırılan Seri / CSV Verisi';
    if (activeEeprom?.positionSamples?.length) return `EEPROM: ${activeEeprom.sourceName}`;
    if (importedSimRun) return `Simülasyon: ${importedSimRun.label}`;
    return 'Örnek Pist 1 Konum İzi (Mode 3 · 250 örnek)';
  }, [sourceMode, importedSimRun, pastedSamples.length, activeEeprom]);

  const analysis = useMemo(
    () =>
      analyzePositionTrace(rawInput, {
        kp,
        kd,
        basePwm,
        maxFwd: config.CONTROL_MAX_PWM_FORWARD,
        maxRev: config.CONTROL_MAX_PWM_BACKWARD,
        errorPeakThreshold: errThreshold,
        pdPeakThreshold: pdThreshold,
      }),
    [rawInput, kp, kd, basePwm, config.CONTROL_MAX_PWM_FORWARD, config.CONTROL_MAX_PWM_BACKWARD, errThreshold, pdThreshold]
  );

  const visibleRange = useMemo(() => {
    const n = analysis.samples.length;
    if (n === 0) return { start: 0, end: 0, slice: [] as typeof analysis.samples };
    const s = Math.max(0, Math.min(n - 2, Math.floor(zoomStart * n)));
    const e = Math.max(s + 2, Math.min(n, Math.ceil(zoomEnd * n)));
    return { start: s, end: e, slice: analysis.samples.slice(s, e) };
  }, [analysis.samples, zoomStart, zoomEnd]);

  const focusPeak = (sampleIdx: number) => {
    const n = Math.max(1, analysis.samples.length);
    const span = Math.max(0.14, 45 / n);
    const center = sampleIdx / n;
    setZoomStart(Math.max(0, center - span / 2));
    setZoomEnd(Math.min(1, center + span / 2));
    setHoverIdx(sampleIdx);
  };

  const handleAnalyzePaste = () => {
    const parsed = parseSerialOrCsvPositionTrace(pasteText, 10);
    if (parsed.length >= 2) {
      setPastedSamples(parsed);
      setSourceMode('pasted');
      setZoomStart(0);
      setZoomEnd(1);
    }
  };

  const handleDownloadCsv = () => {
    const header = 'index;t_ms;position;error;deltaError;pTerm;dTerm;pdOutput;pwmL;pwmR;onLine';
    const rows = analysis.samples.map(
      (s) =>
        `${s.index};${s.tMs};${s.position};${s.error};${s.deltaError};${s.pTerm};${s.dTerm};${s.pdOutput};${s.pwmL};${s.pwmR};${s.onLine ? 1 : 0}`
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `velox_trace_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Chart geometry
  const W = 820;
  const H = 310;
  const PAD = { left: 54, right: 20, top: 20, bottom: 32 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const slice = visibleRange.slice;
  const minT = slice.length > 0 ? slice[0].tMs : 0;
  const maxT = slice.length > 1 ? Math.max(minT + 10, slice[slice.length - 1].tMs) : 1000;
  const xOf = (t: number) => PAD.left + ((t - minT) / (maxT - minT)) * plotW;
  const yErr = (err: number) => PAD.top + plotH / 2 - (Math.max(-7500, Math.min(7500, err)) / 7500) * (plotH * 0.46);
  const yPd = (pd: number) => PAD.top + plotH / 2 - (Math.max(-1000, Math.min(1000, pd)) / 1000) * (plotH * 0.46);
  const yPwm = (pwm: number) => PAD.top + plotH / 2 - (Math.max(-250, Math.min(250, pwm)) / 250) * (plotH * 0.46);

  const buildPath = (fn: (s: (typeof slice)[number]) => number) =>
    slice
      .map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.tMs).toFixed(1)},${fn(s).toFixed(1)}`)
      .join(' ');

  const hoveredSample =
    hoverIdx !== null ? analysis.samples[hoverIdx] ?? null : null;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">İz Analizörü — Hata, PD Kontrol & Pik Teşhisi</h1>
          <p className="text-xs text-slate-400 mt-0.5 font-mono">
            Kaynak: {activeSourceLabel} · {analysis.samples.length} örnek · ~{analysis.sampleRateHz} Hz
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {importedSimRun && (
            <button
              onClick={() => {
                setSourceMode('sim');
                setZoomStart(0);
                setZoomEnd(1);
              }}
              className={`px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer ${
                sourceMode === 'sim'
                  ? 'bg-[#14e0c8]/15 border-[#14e0c8] text-[#14e0c8]'
                  : 'bg-[#161f2b] border-[#2a394b] text-slate-200'
              }`}
            >
              Son Simülasyon Koşusu
            </button>
          )}
          <button
            onClick={() => {
              setSourceMode('auto');
              onLoadSampleEeprom(3);
              setZoomStart(0);
              setZoomEnd(1);
            }}
            className="px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-medium text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            Örnek Pist 1 İzi
          </button>
          <button
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-medium text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            <DownloadSimple size={14} weight="bold" />
            <span>CSV İndir</span>
          </button>
          <button
            onClick={() => {
              setSourceMode('auto');
              onReadUsbAsp();
            }}
            disabled={isBusyUsbAsp}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-semibold hover:bg-[#2ef0d9] cursor-pointer disabled:opacity-50"
          >
            <Usb size={15} weight="bold" />
            <span>USBasp Mod 3 Oku</span>
          </button>
        </div>
      </div>

      {/* Top 4 Barrera-style KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3.5">
          <div className="text-[11px] font-mono uppercase text-slate-400">Aktif Süre</div>
          <div className="text-2xl font-mono font-bold text-white tabular-nums mt-0.5">
            {(analysis.activeTimeMs / 1000).toFixed(3)} <span className="text-sm text-slate-500">s</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-0.5">
            RMS Hata: ±{analysis.rmsError} ({(analysis.rmsError * 0.008).toFixed(1)} mm)
          </div>
        </div>

        <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3.5">
          <div className="text-[11px] font-mono uppercase text-slate-400">Çizgide (En Línea)</div>
          <div className="text-2xl font-mono font-bold text-[#14e0c8] tabular-nums mt-0.5">
            {(analysis.onLineTimeMs / 1000).toFixed(3)} <span className="text-sm text-slate-500">s</span>
          </div>
          <div className="text-[11px] text-emerald-400 font-mono mt-0.5">
            %{analysis.onLinePct} takip kararlılığı
          </div>
        </div>

        <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3.5">
          <div className="text-[11px] font-mono uppercase text-slate-400">Çizgi Dışı (Fuera de Línea)</div>
          <div className="text-2xl font-mono font-bold text-amber-300 tabular-nums mt-0.5">
            {analysis.offLineTimeMs} <span className="text-sm text-slate-500">ms</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-0.5">
            Maks Hata: ±{analysis.maxAbsError}
          </div>
        </div>

        <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3.5">
          <div className="text-[11px] font-mono uppercase text-slate-400">Çizgi Çıkışları / Pikler</div>
          <div className="text-2xl font-mono font-bold text-red-400 tabular-nums mt-0.5">
            {analysis.offLineExits} <span className="text-sm text-slate-500">/ {analysis.peaks.length} pik</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-0.5">
            PD Doyum: {analysis.pdSaturationCount} örnek
          </div>
        </div>
      </div>

      {/* Main Layout: Left Analysis Controls + Right Oscilloscope & Peaks Table */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left Control Rail */}
        <div className="xl:col-span-4 space-y-4">
          <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono uppercase tracking-wider text-[#14e0c8]">
                Canlı PD Yeniden Hesaplama
              </span>
              <button
                onClick={() => {
                  setKp(config.KP);
                  setKd(config.KD);
                  setBasePwm(config.BASE_VELOCITY_PWM);
                }}
                className="text-[11px] font-mono text-slate-400 hover:text-white cursor-pointer"
              >
                Sıfırla
              </button>
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-300">KP (Oransal)</span>
                <span className="text-[#14e0c8]">{kp.toFixed(3)}</span>
              </div>
              <input
                type="range"
                min={0.01}
                max={0.15}
                step={0.002}
                value={kp}
                onChange={(e) => setKp(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-300">KD (Türev)</span>
                <span className="text-amber-300">{kd.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1.2}
                step={0.01}
                value={kd}
                onChange={(e) => setKd(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-300">Taban Hız PWM</span>
                <span className="text-white">{basePwm}</span>
              </div>
              <input
                type="range"
                min={60}
                max={180}
                step={5}
                value={basePwm}
                onChange={(e) => setBasePwm(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#1d2836]">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Hata Pik Eşiği</label>
                <input
                  type="number"
                  step={250}
                  value={errThreshold}
                  onChange={(e) => setErrThreshold(Number(e.target.value))}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2 py-1 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">PD Pik Eşiği</label>
                <input
                  type="number"
                  step={20}
                  value={pdThreshold}
                  onChange={(e) => setPdThreshold(Number(e.target.value))}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2 py-1 text-xs font-mono text-white"
                />
              </div>
            </div>
          </div>

          {/* Paste Serial / CSV Input */}
          <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-2.5">
            <div className="text-xs font-semibold text-white">Seri / CSV İz Yapıştır</div>
            <textarea
              rows={5}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              className="w-full bg-[#080b10] border border-[#222e3d] focus:border-[#14e0c8] outline-none rounded p-2 text-[11px] font-mono text-slate-300"
            />
            <button
              onClick={handleAnalyzePaste}
              className="w-full py-2 rounded-md bg-[#161f2b] border border-[#2b3b4e] hover:border-[#14e0c8] text-xs font-semibold text-white cursor-pointer"
            >
              Yapıştırılan İzi Çözümle
            </button>
          </div>
        </div>

        {/* Right: Interactive Oscilloscope + Peaks Table */}
        <div className="xl:col-span-8 space-y-4">
          <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                <label className="flex items-center gap-1.5 text-[#14e0c8] cursor-pointer">
                  <input type="checkbox" checked={showError} onChange={(e) => setShowError(e.target.checked)} className="accent-[#14e0c8]" />
                  <span>Hata (-7500..+7500)</span>
                </label>
                <label className="flex items-center gap-1.5 text-amber-400 cursor-pointer">
                  <input type="checkbox" checked={showPd} onChange={(e) => setShowPd(e.target.checked)} className="accent-amber-400" />
                  <span>PD Kontrol (±1000)</span>
                </label>
                <label className="flex items-center gap-1.5 text-sky-400 cursor-pointer">
                  <input type="checkbox" checked={showMotors} onChange={(e) => setShowMotors(e.target.checked)} className="accent-sky-400" />
                  <span>Motor PWM (L/R)</span>
                </label>
                <label className="flex items-center gap-1.5 text-red-400 cursor-pointer">
                  <input type="checkbox" checked={showPeaks} onChange={(e) => setShowPeaks(e.target.checked)} className="accent-red-400" />
                  <span>Pikler</span>
                </label>
              </div>

              {(zoomStart > 0 || zoomEnd < 1) && (
                <button
                  onClick={() => {
                    setZoomStart(0);
                    setZoomEnd(1);
                  }}
                  className="px-2 py-1 rounded bg-[#161f2b] border border-[#2a394b] text-[11px] font-mono text-slate-300 hover:text-white cursor-pointer"
                >
                  Tümünü Göster
                </button>
              )}
            </div>

            {/* Hover Live Telemetry Bar */}
            <div className="bg-[#090d12] border border-[#1d2836] rounded px-3 py-1.5 flex flex-wrap items-center justify-between text-[11px] font-mono tabular-nums">
              {hoveredSample ? (
                <>
                  <span className="text-slate-300">
                    #{hoveredSample.index} · t={(hoveredSample.tMs / 1000).toFixed(3)}s
                  </span>
                  <span className="text-[#14e0c8]">
                    Hata: {hoveredSample.error >= 0 ? `+${hoveredSample.error}` : hoveredSample.error}
                  </span>
                  <span className="text-amber-300">
                    PD: {hoveredSample.pdOutput} (P:{hoveredSample.pTerm} D:{hoveredSample.dTerm})
                  </span>
                  <span className="text-sky-300">
                    PWM L:{hoveredSample.pwmL} / R:{hoveredSample.pwmR}
                  </span>
                  <span className={hoveredSample.onLine ? 'text-emerald-400' : 'text-red-400'}>
                    {hoveredSample.onLine ? hoveredSample.state ?? 'ONLINE' : 'OFFLINE'}
                  </span>
                </>
              ) : (
                <span className="text-slate-500">
                  Görünür pencere: {(minT / 1000).toFixed(3)} s – {(maxT / 1000).toFixed(3)} s · Ayrıntı için grafik üzerinde gezinin
                </span>
              )}
            </div>

            {/* High-precision SVG Oscilloscope */}
            <div className="bg-[#090d12] border border-[#1d2836] rounded-lg p-2">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-72 select-none"
                onMouseMove={(e) => {
                  if (slice.length === 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = ((e.clientX - rect.left) / rect.width) * W;
                  const ratio = Math.max(0, Math.min(1, (relX - PAD.left) / plotW));
                  const localIdx = Math.round(ratio * (slice.length - 1));
                  setHoverIdx(slice[localIdx]?.index ?? null);
                }}
                onMouseLeave={() => setHoverIdx(null)}
              >
                {/* Horizontal grid lines */}
                {[-7500, -3750, 0, 3750, 7500].map((v) => (
                  <g key={v}>
                    <line
                      x1={PAD.left}
                      x2={W - PAD.right}
                      y1={yErr(v)}
                      y2={yErr(v)}
                      stroke={v === 0 ? '#334155' : '#1a2433'}
                      strokeDasharray={v === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={PAD.left - 8}
                      y={yErr(v) + 3}
                      textAnchor="end"
                      fill="#64748b"
                      fontSize="10"
                      fontFamily="JetBrains Mono"
                    >
                      {v}
                    </text>
                  </g>
                ))}

                {/* Offline shaded bands */}
                {slice.map((s, idx) => {
                  if (s.onLine) return null;
                  const x0 = xOf(s.tMs);
                  const x1 = idx + 1 < slice.length ? xOf(slice[idx + 1].tMs) : x0 + 4;
                  return (
                    <rect
                      key={`off-${s.index}`}
                      x={x0}
                      y={PAD.top}
                      width={Math.max(2, x1 - x0)}
                      height={plotH}
                      fill="rgba(239,68,68,0.16)"
                    />
                  );
                })}

                {/* Traces */}
                {showMotors && slice.length > 1 && (
                  <>
                    <path d={buildPath((s) => yPwm(s.pwmL))} fill="none" stroke="#38bdf8" strokeWidth="1.2" strokeOpacity="0.8" />
                    <path d={buildPath((s) => yPwm(s.pwmR))} fill="none" stroke="#818cf8" strokeWidth="1.2" strokeOpacity="0.7" />
                  </>
                )}
                {showPd && slice.length > 1 && (
                  <path d={buildPath((s) => yPd(s.pdOutput))} fill="none" stroke="#f59e0b" strokeWidth="1.6" />
                )}
                {showError && slice.length > 1 && (
                  <path d={buildPath((s) => yErr(s.error))} fill="none" stroke="#14e0c8" strokeWidth="1.9" />
                )}

                {/* Peak markers */}
                {showPeaks &&
                  analysis.peaks
                    .filter((p) => p.tMs >= minT && p.tMs <= maxT)
                    .map((p, idx) => {
                      const s = analysis.samples[p.index];
                      if (!s) return null;
                      const cy =
                        p.type === 'offline'
                          ? PAD.top + 12
                          : p.type === 'pd'
                            ? yPd(s.pdOutput)
                            : yErr(s.error);
                      const col =
                        p.type === 'offline'
                          ? '#ef4444'
                          : p.type === 'pd'
                            ? '#fbbf24'
                            : '#f43f5e';
                      return (
                        <circle
                          key={`pk-${idx}`}
                          cx={xOf(p.tMs)}
                          cy={cy}
                          r={3.5}
                          fill={col}
                          stroke="#090d12"
                          strokeWidth="1"
                        />
                      );
                    })}

                {/* Crosshair */}
                {hoveredSample && hoveredSample.tMs >= minT && hoveredSample.tMs <= maxT && (
                  <line
                    x1={xOf(hoveredSample.tMs)}
                    x2={xOf(hoveredSample.tMs)}
                    y1={PAD.top}
                    y2={H - PAD.bottom}
                    stroke="#e2e8f0"
                    strokeOpacity="0.5"
                    strokeDasharray="2 2"
                  />
                )}

                {/* X-axis timestamps */}
                {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                  const tVal = minT + (maxT - minT) * f;
                  return (
                    <text
                      key={f}
                      x={PAD.left + f * plotW}
                      y={H - 8}
                      textAnchor="middle"
                      fill="#64748b"
                      fontSize="10"
                      fontFamily="JetBrains Mono"
                    >
                      {(tVal / 1000).toFixed(2)}s
                    </text>
                  );
                })}
              </svg>
            </div>

            {/* Dual Zoom Window Sliders */}
            <div className="grid grid-cols-2 gap-3 text-[11px] font-mono text-slate-400">
              <div className="flex items-center gap-2">
                <MagnifyingGlassPlus size={14} className="text-[#14e0c8] shrink-0" />
                <span>Başlangıç:</span>
                <input
                  type="range"
                  min={0}
                  max={0.92}
                  step={0.01}
                  value={zoomStart}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setZoomStart(Math.min(v, zoomEnd - 0.06));
                  }}
                  className="flex-1"
                />
              </div>
              <div className="flex items-center gap-2">
                <span>Bitiş:</span>
                <input
                  type="range"
                  min={0.08}
                  max={1}
                  step={0.01}
                  value={zoomEnd}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setZoomEnd(Math.max(v, zoomStart + 0.06));
                  }}
                  className="flex-1"
                />
              </div>
            </div>
          </div>

          {/* Detected Peaks Table (Barrera.ino "Picos detectados") */}
          <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <WarningOctagon size={17} weight="bold" className="text-amber-400" />
                <h2 className="text-sm font-semibold text-white">
                  Tespit Edilen Pikler & Çizgi Çıkışları ({analysis.peaks.length})
                </h2>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                Eşikler: |Hata| ≥ {errThreshold} · |PD| ≥ {pdThreshold}
              </span>
            </div>

            {analysis.peaks.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400 bg-[#090d12] rounded border border-[#1d2836]">
                Belirlenen eşiklerin üzerinde anomali veya pik tespit edilmedi.
              </div>
            ) : (
              <div className="max-h-56 overflow-y-auto">
                <table className="w-full text-xs text-left border-collapse font-mono">
                  <thead>
                    <tr className="border-b border-[#222e3d] text-slate-400 text-[11px]">
                      <th className="py-2 pr-3">Zaman</th>
                      <th className="py-2 pr-3">Örnek #</th>
                      <th className="py-2 pr-3">Olay</th>
                      <th className="py-2 pr-3">Değer</th>
                      <th className="py-2 text-right">Eylem</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2433] tabular-nums">
                    {analysis.peaks.slice(0, 40).map((pk, i) => (
                      <tr key={i} className="hover:bg-[#131b26]">
                        <td className="py-2 pr-3 text-slate-200">{(pk.tMs / 1000).toFixed(3)} s</td>
                        <td className="py-2 pr-3 text-slate-400">#{pk.index}</td>
                        <td className="py-2 pr-3">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              pk.type === 'offline'
                                ? 'bg-red-500/15 text-red-300'
                                : pk.type === 'pd'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {pk.label}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-white">
                          {pk.type === 'offline' ? 'OFFLINE' : pk.value >= 0 ? `+${pk.value}` : pk.value}
                        </td>
                        <td className="py-2 text-right">
                          <button
                            onClick={() => focusPeak(pk.index)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#161f2b] hover:bg-[#14e0c8]/20 text-[#14e0c8] text-[11px] cursor-pointer"
                          >
                            <Eye size={13} />
                            <span>Grafikte Gör</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
