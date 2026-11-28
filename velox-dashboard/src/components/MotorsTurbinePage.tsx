import { useMemo, useState } from 'react';
import { BatteryWarning, Fan, Gauge, Usb } from '@phosphor-icons/react';
import { decodeAtlasEeprom, generateSampleEepromBin } from '../../shared/eepromDecoder.ts';
import type { AtlasConfig, EepromLogDecoded, EepromMode } from '../../shared/types.ts';

interface MotorsTurbinePageProps {
  config: AtlasConfig;
  activeEeprom: EepromLogDecoded | null;
  onReadUsbAsp: () => void;
  onLoadSampleEeprom: (mode: EepromMode) => void;
  isBusyUsbAsp: boolean;
}

export function MotorsTurbinePage({
  config,
  activeEeprom,
  onReadUsbAsp,
  onLoadSampleEeprom,
  isBusyUsbAsp,
}: MotorsTurbinePageProps) {
  const [simBasePwm, setSimBasePwm] = useState(config.BASE_VELOCITY_PWM);
  const [simSteerPwm, setSimSteerPwm] = useState(55);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const samplePower = useMemo(() => {
    const bin = generateSampleEepromBin(4);
    return decodeAtlasEeprom(bin, 'ornek_mode4_tribun_guc_izi.bin');
  }, []);

  const powerLog =
    activeEeprom?.powerSamples && activeEeprom.powerSamples.length > 0
      ? activeEeprom
      : samplePower;

  const samples = powerLog.powerSamples ?? [];
  const summary = powerLog.powerSummary;

  const rawL = simBasePwm + simSteerPwm;
  const rawR = simBasePwm - simSteerPwm;
  const clampedL = Math.max(
    config.CONTROL_MAX_PWM_BACKWARD,
    Math.min(config.CONTROL_MAX_PWM_FORWARD, rawL)
  );
  const clampedR = Math.max(
    config.CONTROL_MAX_PWM_BACKWARD,
    Math.min(config.CONTROL_MAX_PWM_FORWARD, rawR)
  );
  const isSaturatedL = rawL !== clampedL;
  const isSaturatedR = rawR !== clampedR;
  const steeringHeadroom = Math.max(0, config.CONTROL_MAX_PWM_FORWARD - simBasePwm);

  // SVG chart dimensions for Mode 4 Power Sag
  const W = 760;
  const H = 250;
  const PAD = { left: 44, right: 20, top: 18, bottom: 28 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const maxT = samples.length > 0 ? Math.max(100, samples[samples.length - 1].tMs) : 1000;
  const xOf = (t: number) => PAD.left + (t / maxT) * plotW;
  const yOf = (val: number) => PAD.top + plotH - (Math.max(0, Math.min(255, val)) / 255) * plotH;

  const buildPath = (fn: (s: (typeof samples)[number]) => number) =>
    samples
      .map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.tMs).toFixed(1)},${yOf(fn(s)).toFixed(1)}`)
      .join(' ');

  const hovered = hoverIdx !== null ? samples[hoverIdx] : null;
  const sagVerdict =
    !summary || summary.adc6SagPct < 10
      ? { label: 'SAĞLIKLI PİL & KONNEKTÖR', cls: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/35' }
      : summary.adc6SagPct < 18
        ? { label: 'ORTA VOLTAJ ÇÖKMESİ (KONTROL ET)', cls: 'text-amber-300 bg-amber-500/10 border-amber-500/35' }
        : { label: 'KRİTİK PİL / XT30 ÇÖKMESİ!', cls: 'text-red-300 bg-red-500/10 border-red-500/35' };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">Motorlar, Tribün (Impeller) & Güç İzi</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            2× BTN9960LV (Timer1 ~20 kHz) · Emiş Türbini (Timer2 ~31.37 kHz, PWMC=D11) · EEPROM Mod 4 ADC6/ADC7 Analizi
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => onLoadSampleEeprom(4)}
            className="px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs font-medium text-slate-200 hover:border-[#14e0c8] cursor-pointer"
          >
            Örnek 4-Kademe Tribün İzi
          </button>
          <button
            onClick={onReadUsbAsp}
            disabled={isBusyUsbAsp}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-semibold hover:bg-[#2ef0d9] cursor-pointer disabled:opacity-50"
          >
            <Usb size={15} weight="bold" />
            <span>USBasp Mod 4 Oku</span>
          </button>
        </div>
      </div>

      {/* Mode 4 Impeller & ADC6/ADC7 Power Sag Analyzer */}
      <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Fan size={18} weight="bold" className="text-[#14e0c8]" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Tribün PWM & Pil Çökme (Voltage Sag) Grafiği — {powerLog.sourceName}
              </h2>
              <p className="text-xs text-slate-400">
                <code className="font-mono text-slate-300">TraceMode.ino</code> Test #1 otomatik güç izi: 50 → 100 → 150 → 200 PWM kademelerinde ADC6 ve ADC7 tepkisi
              </p>
            </div>
          </div>
          <span className={`text-[11px] font-mono px-2.5 py-1 rounded border ${sagVerdict.cls}`}>
            {sagVerdict.label}
          </span>
        </div>

        {/* Summary KPIs */}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#090d12] border border-[#1d2836] rounded p-3">
              <div className="text-[11px] font-mono text-slate-400">Fan Açık / Kapalı Örnek</div>
              <div className="text-lg font-mono font-semibold text-white tabular-nums mt-0.5">
                {summary.onSamples} <span className="text-slate-500 text-sm">/ {summary.offSamples}</span>
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Toplam {(maxT / 1000).toFixed(2)} sn
              </div>
            </div>
            <div className="bg-[#090d12] border border-[#1d2836] rounded p-3">
              <div className="text-[11px] font-mono text-slate-400">ADC6 (Fan Açık Min / Kapalı)</div>
              <div className="text-lg font-mono font-semibold text-amber-300 tabular-nums mt-0.5">
                {summary.adc6OnMin} <span className="text-slate-500 text-sm">/ {summary.adc6OffAvg}</span>
              </div>
              <div className="text-[11px] text-amber-400/80 font-mono">
                Çökme (Sag): %{summary.adc6SagPct}
              </div>
            </div>
            <div className="bg-[#090d12] border border-[#1d2836] rounded p-3">
              <div className="text-[11px] font-mono text-slate-400">ADC7 (Fan Açık Min / Kapalı)</div>
              <div className="text-lg font-mono font-semibold text-sky-300 tabular-nums mt-0.5">
                {summary.adc7OnMin} <span className="text-slate-500 text-sm">/ {summary.adc7OffAvg}</span>
              </div>
              <div className="text-[11px] text-sky-400/80 font-mono">
                Çökme (Sag): %{summary.adc7SagPct}
              </div>
            </div>
            <div className="bg-[#090d12] border border-[#1d2836] rounded p-3">
              <div className="text-[11px] font-mono text-slate-400">2S Besleme Kuralı</div>
              <div className="text-lg font-mono font-semibold text-[#14e0c8] tabular-nums mt-0.5">
                7.4–8.4 V
              </div>
              <div className="text-[11px] text-slate-500">Min kararlı: 8.1 V · Max PWM 215</div>
            </div>
          </div>
        )}

        {/* SVG Chart */}
        <div className="bg-[#090d12] border border-[#1d2836] rounded-lg p-3 relative">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] font-mono">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5 text-[#14e0c8]">
                <span className="w-3 h-0.5 bg-[#14e0c8]" /> Tribün PWM (0..255)
              </span>
              <span className="flex items-center gap-1.5 text-amber-400">
                <span className="w-3 h-0.5 bg-amber-400" /> ADC6
              </span>
              <span className="flex items-center gap-1.5 text-sky-400">
                <span className="w-3 h-0.5 bg-sky-400" /> ADC7
              </span>
            </div>
            {hovered && (
              <div className="text-slate-200 tabular-nums">
                t={hovered.tMs}ms · PWM=<span className="text-[#14e0c8]">{hovered.pwm}</span> · ADC6=<span className="text-amber-300">{hovered.adc6}</span> · ADC7=<span className="text-sky-300">{hovered.adc7}</span>
              </div>
            )}
          </div>

          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-60 select-none"
            onMouseMove={(e) => {
              if (samples.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * W;
              const ratio = Math.max(0, Math.min(1, (relX - PAD.left) / plotW));
              setHoverIdx(Math.round(ratio * (samples.length - 1)));
            }}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {[0, 64, 128, 192, 255].map((tick) => (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={yOf(tick)}
                  y2={yOf(tick)}
                  stroke="#1c2635"
                  strokeDasharray="3 3"
                />
                <text
                  x={PAD.left - 8}
                  y={yOf(tick) + 3}
                  textAnchor="end"
                  fill="#64748b"
                  fontSize="10"
                  fontFamily="JetBrains Mono"
                >
                  {tick}
                </text>
              </g>
            ))}

            {/* 215 recommended ceiling line */}
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={yOf(215)}
              y2={yOf(215)}
              stroke="#ef4444"
              strokeOpacity="0.4"
              strokeDasharray="4 4"
            />
            <text
              x={W - PAD.right - 4}
              y={yOf(215) - 4}
              textAnchor="end"
              fill="#f87171"
              fontSize="9"
              fontFamily="JetBrains Mono"
            >
              Önerilen Max 215
            </text>

            {/* PWM area */}
            {samples.length > 1 && (
              <>
                <path
                  d={`${buildPath((s) => s.pwm)} L${xOf(samples[samples.length - 1].tMs)},${yOf(0)} L${xOf(samples[0].tMs)},${yOf(0)} Z`}
                  fill="rgba(20,224,200,0.08)"
                />
                <path d={buildPath((s) => s.pwm)} fill="none" stroke="#14e0c8" strokeWidth="2" />
                <path d={buildPath((s) => s.adc6)} fill="none" stroke="#f59e0b" strokeWidth="1.8" />
                <path d={buildPath((s) => s.adc7)} fill="none" stroke="#38bdf8" strokeWidth="1.8" />
              </>
            )}

            {hovered && (
              <line
                x1={xOf(hovered.tMs)}
                x2={xOf(hovered.tMs)}
                y1={PAD.top}
                y2={H - PAD.bottom}
                stroke="#e2e8f0"
                strokeOpacity="0.45"
                strokeDasharray="2 2"
              />
            )}
          </svg>
        </div>
      </div>

      {/* Bottom Split: Differential Drive Headroom Calculator + Safety Rules */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Gauge size={18} weight="bold" className="text-[#14e0c8]" />
            <h2 className="text-sm font-semibold text-white">
              BTN9960LV Diferansiyel Direksiyon Payı Analizörü (H3 Kuralı)
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            ATLAS 1.4.3 motor sürücüleri <code className="font-mono text-slate-200">CONTROL_MAX_PWM_FORWARD = {config.CONTROL_MAX_PWM_FORWARD}</code> ve{' '}
            <code className="font-mono text-slate-200">BACKWARD = {config.CONTROL_MAX_PWM_BACKWARD}</code> ile kırpılır. Taban hız çok yüksek seçilirse dış
            tekerlek doyuma ulaşır ve virajda robot dışa savrulur.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-300">Taban Hız (velocityPWM)</span>
                <span className="text-[#14e0c8]">{simBasePwm} PWM</span>
              </div>
              <input
                type="range"
                min={60}
                max={220}
                step={5}
                value={simBasePwm}
                onChange={(e) => setSimBasePwm(Number(e.target.value))}
                className="w-full"
              />
            </div>
            <div>
              <div className="flex justify-between text-xs font-mono mb-1">
                <span className="text-slate-300">PD Direksiyon (linePWM)</span>
                <span className="text-amber-300">{simSteerPwm >= 0 ? `+${simSteerPwm}` : simSteerPwm}</span>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                step={5}
                value={simSteerPwm}
                onChange={(e) => setSimSteerPwm(Number(e.target.value))}
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2">
            <div className={`p-3 rounded border ${isSaturatedL ? 'bg-red-500/10 border-red-500/40' : 'bg-[#090d12] border-[#1d2836]'}`}>
              <div className="text-[11px] font-mono text-slate-400">Sol Teker (OC1A)</div>
              <div className="text-xl font-mono font-bold text-white tabular-nums mt-0.5">
                {clampedL}
              </div>
              <div className="text-[10px] font-mono text-slate-400">
                Ham: {rawL} {isSaturatedL ? '· KIRPILDI!' : '· OK'}
              </div>
            </div>
            <div className={`p-3 rounded border ${isSaturatedR ? 'bg-red-500/10 border-red-500/40' : 'bg-[#090d12] border-[#1d2836]'}`}>
              <div className="text-[11px] font-mono text-slate-400">Sağ Teker (OC1B)</div>
              <div className="text-xl font-mono font-bold text-white tabular-nums mt-0.5">
                {clampedR}
              </div>
              <div className="text-[10px] font-mono text-slate-400">
                Ham: {rawR} {isSaturatedR ? '· KIRPILDI!' : '· OK'}
              </div>
            </div>
            <div className="p-3 rounded bg-[#090d12] border border-[#1d2836]">
              <div className="text-[11px] font-mono text-slate-400">Dış Teker Payı</div>
              <div className={`text-xl font-mono font-bold tabular-nums mt-0.5 ${steeringHeadroom < 40 ? 'text-amber-400' : 'text-emerald-400'}`}>
                +{steeringHeadroom} PWM
              </div>
              <div className="text-[10px] font-mono text-slate-500">
                {steeringHeadroom < 40 ? 'Dar (<40 PWM)' : 'Yeterli Pay'}
              </div>
            </div>
          </div>
        </div>

        <div className="xl:col-span-5 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2">
            <BatteryWarning size={18} weight="bold" className="text-amber-400" />
            <h2 className="text-sm font-semibold text-white">Saha Tribün & Motor Güvenlik Kuralları</h2>
          </div>
          <ul className="space-y-2 text-xs text-slate-300 leading-relaxed">
            <li className="p-2.5 rounded bg-[#090d12] border border-[#1d2836]">
              <strong className="text-amber-300">78M05 Isınma Koruması:</strong> Kart enerjili iken toplam süre
              kesintisiz <strong>45 saniyeyi</strong> aşmamalıdır. Koşular arasında 1–2 dk soğuma bırakın.
            </li>
            <li className="p-2.5 rounded bg-[#090d12] border border-[#1d2836]">
              <strong className="text-red-300">Türbin 2S Sınırı:</strong> Coreless 1023 türbin yalnızca 2S
              (7.4–8.4 V) balans ucundan beslenir. 3S kullanılırsa test en fazla 8 sn, SB1 köprüsü açık kalmalıdır.
            </li>
            <li className="p-2.5 rounded bg-[#090d12] border border-[#1d2836]">
              <strong className="text-[#14e0c8]">Mandallı Frenleme (H1):</strong> STOP veya failsafe anında motorlar
              o anki PWM değerinden 500 ms içinde doğrusal sıfıra iner; pivot anında ileri fırlama yapmaz.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
