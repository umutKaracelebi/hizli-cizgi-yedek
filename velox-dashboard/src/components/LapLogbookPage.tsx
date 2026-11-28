import { useEffect, useState } from 'react';
import {
  DownloadSimple,
  FlagCheckered,
  Pause,
  Play,
  Plus,
  Timer,
  Trash,
} from '@phosphor-icons/react';
import type { AtlasConfig, LapRecord, TrackDefinition } from '../../shared/types.ts';

interface LapLogbookPageProps {
  config: AtlasConfig;
  tracks: TrackDefinition[];
  activeTrack: TrackDefinition | null;
  laps: LapRecord[];
  onAddLap: (lap: Omit<LapRecord, 'id'>) => Promise<void>;
  onDeleteLap: (id: string) => Promise<void>;
}

export function LapLogbookPage({
  config,
  tracks,
  activeTrack,
  laps,
  onAddLap,
  onDeleteLap,
}: LapLogbookPageProps) {
  // Live Pit-side Stopwatch
  const [swRunning, setSwRunning] = useState(false);
  const [swElapsedMs, setSwElapsedMs] = useState(0);

  // Add lap form
  const [trackId, setTrackId] = useState(activeTrack?.id ?? tracks[0]?.id ?? 'pist-1-fibonacci');
  const [lapSec, setLapSec] = useState('12.450');
  const [firmware, setFirmware] = useState('ATLAS_Takim (27 Eyl)');
  const [velocityPwm, setVelocityPwm] = useState(config.BASE_VELOCITY_PWM);
  const [impellerPwm, setImpellerPwm] = useState(config.IMPELLER_PWM);
  const [batteryVoltage, setBatteryVoltage] = useState(8.28);
  const [batteryType, setBatteryType] = useState<'2S' | '3S'>('2S');
  const [status, setStatus] = useState<LapRecord['status']>('CLEAN');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!swRunning) return;
    const startAt = performance.now() - swElapsedMs;
    let raf = 0;
    const loop = () => {
      setSwElapsedMs(Math.round(performance.now() - startAt));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swRunning]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const sec = Number(lapSec.replace(',', '.'));
    if (!Number.isFinite(sec) || sec <= 0) return;
    const tr = tracks.find((t) => t.id === trackId);
    await onAddLap({
      date: new Date().toISOString(),
      trackId,
      trackName: tr?.name ?? trackId,
      lapTimeMs: Math.round(sec * 1000),
      firmware,
      velocityPwm,
      impellerPwm,
      kp: config.KP,
      kd: config.KD,
      batteryVoltage,
      batteryType,
      status,
      notes,
    });
    setNotes('');
  };

  const handleExportCsv = () => {
    const header = 'date;track;lap_s;firmware;pwm;impeller;kp;kd;battery_v;type;status;notes';
    const rows = laps.map(
      (l) =>
        `${l.date};${l.trackName};${(l.lapTimeMs / 1000).toFixed(3)};${l.firmware};${l.velocityPwm};${l.impellerPwm};${l.kp};${l.kd};${l.batteryVoltage};${l.batteryType};${l.status};"${l.notes.replace(/"/g, '""')}"`
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `velox_tur_gunlugu_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cleanLaps = laps
    .filter((l) => l.status === 'CLEAN')
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">Tur Kronometresi & Saha Koşu Günlüğü</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            MZ80 kapı kronometresi + canlı pit kronometresi, pil gerilimi ve PID gelişim kaydı
          </p>
        </div>
        <button
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#161f2b] border border-[#2a394b] hover:border-[#14e0c8] text-xs font-medium text-slate-200 cursor-pointer"
        >
          <DownloadSimple size={14} weight="bold" />
          <span>CSV Raporu İndir</span>
        </button>
      </div>

      {/* Top Row: Live Pit Stopwatch + Add Run Form */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Live Stopwatch */}
        <div className="xl:col-span-4 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-mono uppercase text-[#14e0c8]">
              <Timer size={16} weight="bold" />
              <span>Canlı Saha Kronometresi</span>
            </div>
            <div className="text-4xl font-mono font-bold text-white tabular-nums tracking-tight mt-3">
              {(swElapsedMs / 1000).toFixed(3)} <span className="text-lg text-slate-500">s</span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Ölçülen süreyi tek tıkla sağdaki koşu formuna aktarabilirsiniz.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setSwRunning((r) => !r)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-bold cursor-pointer"
            >
              {swRunning ? <Pause size={15} weight="bold" /> : <Play size={15} weight="bold" />}
              <span>{swRunning ? 'Durdur' : 'Başlat'}</span>
            </button>
            <button
              onClick={() => {
                setSwRunning(false);
                if (swElapsedMs > 0) setLapSec((swElapsedMs / 1000).toFixed(3));
              }}
              className="px-3 py-2 rounded-md bg-[#161f2b] border border-[#2a394b] hover:border-[#14e0c8] text-xs font-medium text-white cursor-pointer"
            >
              Forma Aktar
            </button>
            <button
              onClick={() => {
                setSwRunning(false);
                setSwElapsedMs(0);
              }}
              className="px-3 py-2 rounded-md bg-[#161f2b] border border-[#2a394b] text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Sıfırla
            </button>
          </div>
        </div>

        {/* Add Run Form */}
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-8 bg-[#0f151e] border border-[#222e3d] rounded-lg p-5 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Plus size={16} weight="bold" className="text-[#14e0c8]" />
            <span>Yeni Saha Koşusu Ekle</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="col-span-2">
              <label className="block text-[11px] text-slate-400 mb-1">Pist</label>
              <select
                value={trackId}
                onChange={(e) => setTrackId(e.target.value)}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs text-white"
              >
                {tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Tur Süresi (sn)</label>
              <input
                type="text"
                value={lapSec}
                onChange={(e) => setLapSec(e.target.value)}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs font-mono text-[#14e0c8]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Durum</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as LapRecord['status'])}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs text-white"
              >
                <option value="CLEAN">TEMİZ TUR</option>
                <option value="DASH_ISSUE">KESİK SORUNU</option>
                <option value="CORNER_OUT">90° KÖŞE ÇIKIŞI</option>
                <option value="DNF">TAMAMLANMADI (DNF)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Hız PWM</label>
              <input
                type="number"
                value={velocityPwm}
                onChange={(e) => setVelocityPwm(Number(e.target.value))}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Türbin PWM</label>
              <input
                type="number"
                value={impellerPwm}
                onChange={(e) => setImpellerPwm(Number(e.target.value))}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Pil (V / Tip)</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  step="0.01"
                  value={batteryVoltage}
                  onChange={(e) => setBatteryVoltage(Number(e.target.value))}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2 py-1.5 text-xs font-mono text-white"
                />
                <select
                  value={batteryType}
                  onChange={(e) => setBatteryType(e.target.value as '2S' | '3S')}
                  className="bg-[#090d12] border border-[#263445] rounded px-1.5 py-1.5 text-xs font-mono text-white"
                >
                  <option value="2S">2S</option>
                  <option value="3S">3S</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Firmware</label>
              <input
                type="text"
                value={firmware}
                onChange={(e) => setFirmware(e.target.value)}
                className="w-full bg-[#090d12] border border-[#263445] rounded px-2 py-1.5 text-xs text-white"
              />
            </div>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Saha gözlemi (ör. üst-orta 90° köşede hafif salınım, KD artırılacak)..."
              className="flex-1 bg-[#090d12] border border-[#263445] rounded px-3 py-1.5 text-xs text-white placeholder:text-slate-600"
            />
            <button
              type="submit"
              className="px-4 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-bold hover:bg-[#2ef0d9] cursor-pointer"
            >
              Kaydet
            </button>
          </div>
        </form>
      </div>

      {/* Lap Time Progression Mini Bar Chart */}
      {cleanLaps.length >= 2 && (
        <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4">
          <div className="flex items-center gap-2 text-xs font-mono uppercase text-slate-400 mb-3">
            <FlagCheckered size={15} className="text-[#14e0c8]" />
            <span>Temiz Tur Gelişim Grafiği (s)</span>
          </div>
          <div className="flex items-end gap-3 h-28 bg-[#090d12] border border-[#1d2836] rounded p-3">
            {(() => {
              const maxMs = Math.max(...cleanLaps.map((l) => l.lapTimeMs));
              const minMs = Math.min(...cleanLaps.map((l) => l.lapTimeMs));
              return cleanLaps.map((l) => {
                const hPct = Math.max(20, (l.lapTimeMs / maxMs) * 100);
                const isBest = l.lapTimeMs === minMs;
                return (
                  <div key={l.id} className="flex-1 h-full flex flex-col justify-end items-center gap-1">
                    <span className={`text-[10px] font-mono tabular-nums ${isBest ? 'text-emerald-400 font-bold' : 'text-slate-300'}`}>
                      {(l.lapTimeMs / 1000).toFixed(2)}s
                    </span>
                    <div
                      className={`w-full max-w-[44px] rounded-t ${isBest ? 'bg-emerald-400' : 'bg-[#14e0c8]/75'}`}
                      style={{ height: `${hPct}%` }}
                    />
                    <span className="text-[10px] font-mono text-slate-500">PWM {l.velocityPwm}</span>
                  </div>
                );
              });
            })()}
          </div>
        </div>
      )}

      {/* Full Laps Table */}
      <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 overflow-x-auto">
        <table className="w-full text-xs text-left border-collapse">
          <thead>
            <tr className="border-b border-[#222e3d] text-slate-400 font-mono text-[11px]">
              <th className="py-2 pr-3">Tarih</th>
              <th className="py-2 pr-3">Pist</th>
              <th className="py-2 pr-3">Tur Süresi</th>
              <th className="py-2 pr-3">PWM / Fan</th>
              <th className="py-2 pr-3">KP / KD</th>
              <th className="py-2 pr-3">Pil</th>
              <th className="py-2 pr-3">Durum</th>
              <th className="py-2 pr-3">Notlar</th>
              <th className="py-2 text-right">Sil</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1a2433]">
            {laps.map((l) => (
              <tr key={l.id} className="hover:bg-[#131b26]">
                <td className="py-2.5 pr-3 font-mono text-slate-400 whitespace-nowrap">
                  {new Date(l.date).toLocaleDateString('tr-TR')}
                </td>
                <td className="py-2.5 pr-3 text-white font-medium">{l.trackName}</td>
                <td className="py-2.5 pr-3 font-mono font-bold text-[#14e0c8] tabular-nums">
                  {(l.lapTimeMs / 1000).toFixed(3)} s
                </td>
                <td className="py-2.5 pr-3 font-mono text-slate-200 tabular-nums">
                  {l.velocityPwm} / {l.impellerPwm}
                </td>
                <td className="py-2.5 pr-3 font-mono text-slate-300 tabular-nums">
                  {l.kp} / {l.kd}
                </td>
                <td className="py-2.5 pr-3 font-mono text-slate-300 tabular-nums">
                  {l.batteryVoltage}V ({l.batteryType})
                </td>
                <td className="py-2.5 pr-3">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                      l.status === 'CLEAN'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {l.status}
                  </span>
                </td>
                <td className="py-2.5 pr-3 text-slate-400 max-w-xs truncate">{l.notes || '—'}</td>
                <td className="py-2.5 text-right">
                  <button
                    onClick={() => onDeleteLap(l.id)}
                    className="p-1 text-slate-500 hover:text-red-400 cursor-pointer"
                  >
                    <Trash size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
