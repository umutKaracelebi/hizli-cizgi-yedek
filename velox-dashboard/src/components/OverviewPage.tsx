import { useState } from 'react';
import {
  Pulse,
  CheckCircle,
  Cpu,
  Fan,
  Gauge,
  MapTrifold,
  Play,
  ShieldWarning,
  SlidersHorizontal,
  Timer,
  Usb,
  Warning,
} from '@phosphor-icons/react';
import { ATLAS_HARDWARE, validateAtlasConfig } from '../../shared/atlasSpecs.ts';
import type {
  AtlasConfig,
  EepromLogDecoded,
  LapRecord,
  TrackDefinition,
  UsbAspStatus,
} from '../../shared/types.ts';

export type NavTab =
  | 'overview'
  | 'hardware'
  | 'sensors'
  | 'motors'
  | 'trace'
  | 'simulator'
  | 'laps';

interface OverviewPageProps {
  config: AtlasConfig;
  activeTrack: TrackDefinition | null;
  tracks: TrackDefinition[];
  usbaspStatus: UsbAspStatus | null;
  activeEeprom: EepromLogDecoded | null;
  laps: LapRecord[];
  onNavigate: (tab: NavTab) => void;
  onReadUsbAsp: () => void;
  isBusyUsbAsp: boolean;
}

const PRE_RUN_CHECKS = [
  { id: 'batt', label: '2S LiPo gerilimi >= 8.1 V (tam dolu 8.4 V), XT30 sağlam takılı' },
  { id: 'turbine', label: 'Türbin yalnızca 2S balans soketinden besleniyor (asla 3S değil)' },
  { id: 'skirt', label: 'Emiş eteği temiz ve düz (toz / bükülme yok)' },
  { id: 'mode', label: 'Kalibrasyonda SW2 (Siyah Çizgi) seçilecek, 16 sensör tam taranacak' },
  { id: 'mebstart', label: 'MEBSTART beklemede 5V (LED0 yavaş blink = ARMED)' },
  { id: 'thermal', label: '78M05 ısınma sınırı: tek oturumda kesintisiz 45 sn aşılmayacak' },
];

export function OverviewPage({
  config,
  activeTrack,
  tracks,
  usbaspStatus,
  activeEeprom,
  laps,
  onNavigate,
  onReadUsbAsp,
  isBusyUsbAsp,
}: OverviewPageProps) {
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const warnings = validateAtlasConfig(config);
  const checkedCount = Object.values(checked).filter(Boolean).length;

  const trackLaps = laps.filter(
    (l) => l.status === 'CLEAN' && (!activeTrack || l.trackId === activeTrack.id)
  );
  const bestLap =
    trackLaps.length > 0
      ? trackLaps.reduce((a, b) => (a.lapTimeMs < b.lapTimeMs ? a : b))
      : null;

  const flashPct = Math.round(
    (ATLAS_HARDWARE.atlasTakimFlashBytes / ATLAS_HARDWARE.flashBytes) * 100
  );
  const sramPct = Math.round(
    (ATLAS_HARDWARE.atlasTakimSramBytes / ATLAS_HARDWARE.sramBytes) * 100
  );
  const eepromUsedBytes = activeEeprom?.header.valid
    ? 12 + activeEeprom.header.count * activeEeprom.header.recordLength
    : 0;
  const eepromPct = Math.round((eepromUsedBytes / ATLAS_HARDWARE.eepromBytes) * 100);

  return (
    <div className="space-y-6">
      {/* Top Pit-Wall Hero Strip */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-8 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-mono text-[#14e0c8] tracking-wider uppercase">
                <Cpu size={15} weight="bold" />
                <span>{ATLAS_HARDWARE.model} · {ATLAS_HARDWARE.mcu}</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-white mt-1">
                VELOX Kontrol & Telemetri Merkezi
              </h1>
              <p className="text-sm text-slate-400 mt-1 max-w-2xl">
                USBasp ile 1024 B EEPROM verisi okuma, 16× QRE1113GR sensör barı teşhisi,
                tribün güç çökmesi analizi, PD iz çözümleme ve Pist 1 (Fibonacci 200×280 cm)
                2B fizik simülatörü tek çatıda.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={onReadUsbAsp}
                disabled={isBusyUsbAsp}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#14e0c8] text-[#071316] font-semibold text-sm hover:bg-[#2ef0d9] active:scale-[0.98] transition disabled:opacity-50 cursor-pointer"
              >
                <Usb size={17} weight="bold" />
                <span>{isBusyUsbAsp ? 'USBasp Okunuyor...' : 'USBasp EEPROM Oku'}</span>
              </button>
              <button
                onClick={() => onNavigate('simulator')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#161f2b] border border-[#2a394b] text-slate-100 font-medium text-sm hover:border-[#14e0c8]/60 hover:text-white active:scale-[0.98] transition cursor-pointer"
              >
                <Play size={16} weight="bold" className="text-[#14e0c8]" />
                <span>Pist 1 Simülatörü</span>
              </button>
            </div>
          </div>

          {/* Key Telemetry Metrics Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[#1d2836]">
            <div className="bg-[#0b1017] border border-[#1d2836] rounded-md p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Taban / Maks PWM</div>
              <div className="text-xl font-mono font-semibold text-white tabular-nums mt-0.5">
                {config.BASE_VELOCITY_PWM} <span className="text-slate-500 text-sm">/ {config.MAX_VELOCITY_PWM}</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Sınır: +{config.CONTROL_MAX_PWM_FORWARD} / {config.CONTROL_MAX_PWM_BACKWARD}</div>
            </div>
            <div className="bg-[#0b1017] border border-[#1d2836] rounded-md p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">
                PD Kontrol (<span className="normal-case">{config.CONTROL_LOOP_PERIOD_US} µs</span>)
              </div>
              <div className="text-xl font-mono font-semibold text-[#14e0c8] tabular-nums mt-0.5">
                {config.KP.toFixed(3)} <span className="text-slate-500 text-sm">/ {config.KD.toFixed(2)}</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                ~{Math.round(1_000_000 / config.CONTROL_LOOP_PERIOD_US)} Hz · KD/KP = {(config.KD / Math.max(0.001, config.KP)).toFixed(1)}×
              </div>
            </div>
            <div className="bg-[#0b1017] border border-[#1d2836] rounded-md p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Emiş Türbini</div>
              <div className="text-xl font-mono font-semibold text-white tabular-nums mt-0.5">
                {config.IMPELLER_PWM} <span className="text-slate-500 text-sm">/ 255</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                %{Math.round((config.IMPELLER_PWM / 255) * 100)} görev · 2S balans
              </div>
            </div>
            <div className="bg-[#0b1017] border border-[#1d2836] rounded-md p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">En İyi Tur ({activeTrack?.shortName ?? 'Pist 1'})</div>
              <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                {bestLap ? `${(bestLap.lapTimeMs / 1000).toFixed(3)} s` : '—'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {bestLap ? `PWM ${bestLap.velocityPwm} · ${bestLap.batteryVoltage}V` : 'Henüz kayıt yok'}
              </div>
            </div>
          </div>
        </div>

        {/* Right: ATmega328P Resource Budget */}
        <div className="xl:col-span-4 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono uppercase tracking-wider text-slate-400">
                ATmega328P-AU Bellek Bütçesi
              </span>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                  usbaspStatus?.avrdudeFound
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                {usbaspStatus?.avrdudeFound ? 'avrdude HAZIR' : 'avrdude YOK'}
              </span>
            </div>

            <div className="space-y-3.5 mt-4">
              <div>
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span className="text-slate-300">Flash (ATLAS_Takim)</span>
                  <span className="text-slate-400 tabular-nums">
                    {ATLAS_HARDWARE.atlasTakimFlashBytes} / {ATLAS_HARDWARE.flashBytes} B ({flashPct}%)
                  </span>
                </div>
                <div className="h-2 bg-[#161f2b] rounded overflow-hidden">
                  <div className="h-full bg-[#14e0c8]" style={{ width: `${flashPct}%` }} />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span className="text-slate-300">SRAM (Dinamik Bellek)</span>
                  <span className="text-emerald-400 tabular-nums">
                    {ATLAS_HARDWARE.atlasTakimSramBytes} / {ATLAS_HARDWARE.sramBytes} B ({sramPct}%)
                  </span>
                </div>
                <div className="h-2 bg-[#161f2b] rounded overflow-hidden">
                  <div className="h-full bg-emerald-400" style={{ width: `${sramPct}%` }} />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span className="text-slate-300">EEPROM (ATLS İzi)</span>
                  <span className="text-amber-300 tabular-nums">
                    {eepromUsedBytes} / {ATLAS_HARDWARE.eepromBytes} B ({eepromPct}%)
                  </span>
                </div>
                <div className="h-2 bg-[#161f2b] rounded overflow-hidden">
                  <div className="h-full bg-amber-400" style={{ width: `${Math.max(2, eepromPct)}%` }} />
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono truncate">
                  {activeEeprom?.header.valid
                    ? `Yüklü: ${activeEeprom.sourceName} (${activeEeprom.header.modeName})`
                    : 'Henüz EEPROM izi yüklenmedi'}
                </div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#1d2836] flex items-center justify-between text-xs">
            <span className="text-slate-400">Kayıtlı Pist Sayısı: <strong className="text-white font-mono">{tracks.length}</strong></span>
            <button
              onClick={() => onNavigate('hardware')}
              className="text-[#14e0c8] hover:underline font-medium cursor-pointer"
            >
              USBasp & Derleyici →
            </button>
          </div>
        </div>
      </div>

      {/* Quick Module Launch Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {[
          {
            tab: 'simulator' as NavTab,
            icon: MapTrifold,
            title: 'Pist Haritası & 2B Fizik Simülatörü',
            desc: 'Gerçek ATLAS_Takim RunControl.ino algoritmasını Pist 1 (Fibonacci) üzerinde test et, çoklu koşu izlerini karşılaştır ve yeni pist çiz.',
            meta: activeTrack ? `${activeTrack.shortName} · ${(activeTrack.lengthMm / 1000).toFixed(2)} m` : 'Pist 1',
          },
          {
            tab: 'trace' as NavTab,
            icon: Pulse,
            title: 'İz Analizörü (Error & PD Pikleri)',
            desc: 'EEPROM Mode 3 veya simülasyon verisindeki hata, PD kontrol çıkışı, çizgi kaybı ve darbe piklerini grafikte yakınlaştırarak incele.',
            meta: 'KP / KD canlı yeniden hesaplama',
          },
          {
            tab: 'sensors' as NavTab,
            icon: Gauge,
            title: '16× QRE1113GR Sensör Barı',
            desc: 'Her sensörün MAX / MIN / TH kontrastını doğrula (CAL_MIN_CONTRAST=30), kare-kare EEPROM sensör kaydını oynat.',
            meta: '120 mm bar · 8 mm aralık',
          },
          {
            tab: 'motors' as NavTab,
            icon: Fan,
            title: 'Motorlar, Tribün & ADC6/7 Güç İzi',
            desc: 'BTN9960LV diferansiyel payını ölç, Mode 4 tribün rampasındaki pil voltaj çökmesini (sag) tespit et.',
            meta: 'Timer1 20 kHz · Timer2 31 kHz',
          },
          {
            tab: 'hardware' as NavTab,
            icon: SlidersHorizontal,
            title: 'USBasp Köprüsü & Parametre Editörü',
            desc: 'ATLAS_Takim parametrelerini güvenlik kontrolüyle düzenle, avr-gcc ile derle, USBasp üzerinden doğrudan yükle ve EEPROM oku.',
            meta: 'ATmega328P · ICSP 6-pin',
          },
          {
            tab: 'laps' as NavTab,
            icon: Timer,
            title: 'Tur Kronometresi & Saha Günlüğü',
            desc: 'MZ80 kronometre turlarını, pil voltajlarını ve PID denemelerini kaydet; pist bazında gelişim eğrisini takip et.',
            meta: `${laps.length} kayıtlı koşu`,
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.tab}
              onClick={() => onNavigate(card.tab)}
              className="text-left bg-[#0f151e] border border-[#222e3d] hover:border-[#14e0c8]/50 rounded-lg p-4 transition group cursor-pointer flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-center justify-between">
                  <div className="p-2 rounded-md bg-[#161f2b] text-[#14e0c8] group-hover:bg-[#14e0c8]/15 transition">
                    <Icon size={20} weight="bold" />
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">{card.meta}</span>
                </div>
                <h3 className="text-sm font-semibold text-white mt-3 group-hover:text-[#14e0c8] transition">
                  {card.title}
                </h3>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">{card.desc}</p>
              </div>
              <div className="text-[11px] font-mono text-[#14e0c8]/80 group-hover:text-[#14e0c8]">
                Modülü Aç →
              </div>
            </button>
          );
        })}
      </div>

      {/* Bottom Split: Pre-Run Safety Checklist + Active Config Warnings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <CheckCircle size={18} weight="bold" className="text-[#14e0c8]" />
              <h2 className="text-sm font-semibold text-white">Koşu Öncesi Saha Güvenlik Kontrolü</h2>
            </div>
            <span className="text-xs font-mono text-slate-400">
              {checkedCount} / {PRE_RUN_CHECKS.length} Tamamlandı
            </span>
          </div>
          <div className="space-y-2">
            {PRE_RUN_CHECKS.map((item) => {
              const isDone = Boolean(checked[item.id]);
              return (
                <label
                  key={item.id}
                  className={`flex items-start gap-2.5 p-2.5 rounded-md border text-xs cursor-pointer transition ${
                    isDone
                      ? 'bg-emerald-500/8 border-emerald-500/30 text-slate-200'
                      : 'bg-[#0b1017] border-[#1d2836] text-slate-300 hover:border-[#2c3b4f]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isDone}
                    onChange={() =>
                      setChecked((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    className="mt-0.5 accent-[#14e0c8]"
                  />
                  <span>{item.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <ShieldWarning size={18} weight="bold" className="text-amber-400" />
              <h2 className="text-sm font-semibold text-white">Aktif Parametre Güvenlik Denetimi</h2>
            </div>
            {warnings.length === 0 ? (
              <div className="p-3.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200">
                Tüm ATLAS 1.4.3 parametreleri güvenli çalışma aralığında. Diferansiyel direksiyon
                payı (H3), türbin üst sınırı (≤215) ve Pist 1 kesikli çizgi penceresi doğrulandı.
              </div>
            ) : (
              <div className="space-y-2">
                {warnings.map((w, idx) => (
                  <div
                    key={idx}
                    className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                      w.severity === 'error'
                        ? 'bg-red-500/10 border-red-500/30 text-red-200'
                        : w.severity === 'warning'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                    }`}
                  >
                    <Warning size={15} weight="bold" className="shrink-0 mt-0.5" />
                    <div>
                      <span className="font-mono font-semibold">{w.field}:</span> {w.message}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-[#1d2836] text-[11px] text-slate-400 space-y-1 font-mono">
            <div>Şasi: {ATLAS_HARDWARE.dimensionsCm.width} × {ATLAS_HARDWARE.dimensionsCm.length} × {ATLAS_HARDWARE.dimensionsCm.height} cm · {ATLAS_HARDWARE.weightDryG} g (pilsiz)</div>
            <div>Sürücü: {ATLAS_HARDWARE.motorDrivers}</div>
            <div>Sensör: {ATLAS_HARDWARE.sensorModel}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
