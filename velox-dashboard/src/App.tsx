import { useEffect, useMemo, useState } from 'react';
import {
  Pulse,
  Cpu,
  Fan,
  Flame,
  Gauge,
  List,
  MapTrifold,
  SlidersHorizontal,
  Timer,
  Usb,
  X,
} from '@phosphor-icons/react';
import { DEFAULT_ATLAS_CONFIG } from '../shared/atlasSpecs.ts';
import type {
  AtlasConfig,
  EepromLogDecoded,
  EepromMode,
  LapRecord,
  SavedLogInfo,
  SimulationRunSummary,
  TrackDefinition,
  UsbAspStatus,
} from '../shared/types.ts';
import { HardwareUsbaspPage } from './components/HardwareUsbaspPage.tsx';
import { LapLogbookPage } from './components/LapLogbookPage.tsx';
import { MotorsTurbinePage } from './components/MotorsTurbinePage.tsx';
import { OverviewPage, type NavTab } from './components/OverviewPage.tsx';
import { SensorsPage } from './components/SensorsPage.tsx';
import { TraceAnalyzerPage } from './components/TraceAnalyzerPage.tsx';
import { TrackSimulatorPage } from './components/TrackSimulatorPage.tsx';
import { veloxApi } from './lib/api.ts';

const VALID_TABS: NavTab[] = ['overview', 'hardware', 'sensors', 'motors', 'trace', 'simulator', 'laps'];

function getInitialTab(): NavTab {
  const hash = window.location.hash.replace(/^#/, '') as NavTab;
  return VALID_TABS.includes(hash) ? hash : 'overview';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    window.history.replaceState(null, '', `#${activeTab}`);
  }, [activeTab]);

  // Core shared state synced with local backend
  const [config, setConfig] = useState<AtlasConfig>(DEFAULT_ATLAS_CONFIG);
  const [tracks, setTracks] = useState<TrackDefinition[]>([]);
  const [activeTrackId, setActiveTrackId] = useState<string>('pist-1-fibonacci');
  const [usbaspStatus, setUsbaspStatus] = useState<UsbAspStatus | null>(null);
  const [savedLogs, setSavedLogs] = useState<SavedLogInfo[]>([]);
  const [activeEeprom, setActiveEeprom] = useState<EepromLogDecoded | null>(null);
  const [laps, setLaps] = useState<LapRecord[]>([]);
  const [importedSimRun, setImportedSimRun] = useState<SimulationRunSummary | null>(null);

  const [isBusyUsbAsp, setIsBusyUsbAsp] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // 78M05 Thermal Guard Stopwatch (ATLAS Manual 45s safety rule!)
  const [thermalRunning, setThermalRunning] = useState(false);
  const [thermalSeconds, setThermalSeconds] = useState(0);

  const pushToast = (type: 'ok' | 'err' | 'info', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  };

  // Initial data load
  useEffect(() => {
    (async () => {
      try {
        const [cfgRes, trRes, statusRes, logsRes, lapsRes] = await Promise.all([
          veloxApi.getConfig(),
          veloxApi.listTracks(),
          veloxApi.getUsbAspStatus(),
          veloxApi.listLogs(),
          veloxApi.listLaps(),
        ]);
        setConfig(cfgRes.config);
        setTracks(trRes.tracks);
        if (trRes.tracks.length > 0) {
          const primary = trRes.tracks.find((t) => t.isPrimary) ?? trRes.tracks[0];
          setActiveTrackId(primary.id);
        }
        setUsbaspStatus(statusRes);
        setSavedLogs(logsRes.logs);
        setLaps(lapsRes.laps);

        // Auto-load the latest saved EEPROM log if present
        if (logsRes.logs.length > 0) {
          const first = await veloxApi.readLog(logsRes.logs[0].filename);
          setActiveEeprom(first.decoded);
        }
      } catch (err) {
        pushToast(
          'info',
          err instanceof Error
            ? `Sunucu bağlantısı bekleniyor: ${err.message}`
            : 'Yerel API bekleniyor'
        );
      }
    })();
  }, []);

  // Thermal Guard 1-second ticker
  useEffect(() => {
    if (!thermalRunning) return;
    const id = window.setInterval(() => {
      setThermalSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [thermalRunning]);

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) ?? tracks[0] ?? null,
    [tracks, activeTrackId]
  );

  const handleUpdateConfig = (next: AtlasConfig) => {
    setConfig(next);
    veloxApi.saveConfig(next).catch(() => {});
  };

  const handleProbeUsbAsp = async (programmer = 'usbasp', port = '') => {
    setIsBusyUsbAsp(true);
    try {
      const st = await veloxApi.probeUsbAsp(programmer, 'm328p', port);
      setUsbaspStatus(st);
      if (st.connected) {
        pushToast('ok', `USBasp bağlı! Hedef: ${st.mcuName ?? 'ATmega328P'} (${st.mcuSignature})`);
      } else {
        pushToast('err', st.error || 'USBasp yanıt vermedi.');
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'USBasp bağlantı hatası');
    } finally {
      setIsBusyUsbAsp(false);
    }
  };

  const handleReadUsbAsp = async (programmer = 'usbasp', port = '') => {
    setIsBusyUsbAsp(true);
    try {
      const res = await veloxApi.readEepromUsbAsp(programmer, 'm328p', port);
      setActiveEeprom(res.decoded);
      const logsRes = await veloxApi.listLogs();
      setSavedLogs(logsRes.logs);
      pushToast(
        'ok',
        `EEPROM okundu: ${res.decoded.header.modeName} (${res.decoded.header.count} kayıt)`
      );
      // Automatically jump to the matching visualization module if valid
      if (res.decoded.header.valid) {
        if (res.decoded.header.mode === 0 || res.decoded.header.mode === 1 || res.decoded.header.mode === 2) {
          setActiveTab('sensors');
        } else if (res.decoded.header.mode === 3) {
          setActiveTab('trace');
        } else if (res.decoded.header.mode === 4) {
          setActiveTab('motors');
        }
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'USBasp EEPROM okuma başarısız');
    } finally {
      setIsBusyUsbAsp(false);
    }
  };

  const handleClearUsbAsp = async (programmer = 'usbasp', port = '') => {
    setIsBusyUsbAsp(true);
    try {
      await veloxApi.clearEepromUsbAsp(programmer, 'm328p', port);
      pushToast('ok', 'ATmega328P EEPROM (1024 B) başarıyla 0xFF ile temizlendi.');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'EEPROM temizleme hatası');
    } finally {
      setIsBusyUsbAsp(false);
    }
  };

  const handleSelectLog = async (filename: string) => {
    try {
      const res = await veloxApi.readLog(filename);
      setActiveEeprom(res.decoded);
      pushToast('info', `Yüklendi: ${filename} (${res.decoded.header.modeName})`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Log okunamadı');
    }
  };

  const handleLoadSampleEeprom = async (mode: EepromMode) => {
    try {
      const res = await veloxApi.generateSampleLog(mode);
      setActiveEeprom(res.decoded);
      pushToast('ok', `Örnek EEPROM üretildi: ${res.decoded.header.modeName}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Örnek üretilemedi');
    }
  };

  const handleUploadEepromBin = async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binStr = '';
    for (let i = 0; i < bytes.length; i++) binStr += String.fromCharCode(bytes[i]);
    const base64 = btoa(binStr);
    try {
      const res = await veloxApi.uploadLog(file.name, base64);
      setActiveEeprom(res.decoded);
      const logsRes = await veloxApi.listLogs();
      setSavedLogs(logsRes.logs);
      pushToast('ok', `Dosya çözümlendi: ${file.name} (${res.decoded.header.modeName})`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : 'Dosya yüklenemedi');
    }
  };

  const handleSaveTrack = async (track: TrackDefinition) => {
    const res = await veloxApi.saveTrack(track);
    const list = await veloxApi.listTracks();
    setTracks(list.tracks);
    pushToast('ok', `Pist kaydedildi: ${res.track.name}`);
  };

  const handleDeleteTrack = async (id: string) => {
    await veloxApi.deleteTrack(id);
    const list = await veloxApi.listTracks();
    setTracks(list.tracks);
    if (activeTrackId === id && list.tracks.length > 0) {
      setActiveTrackId(list.tracks[0].id);
    }
    pushToast('info', 'Özel pist silindi.');
  };

  const handleAddLap = async (lap: Omit<LapRecord, 'id'>) => {
    await veloxApi.addLap(lap);
    const list = await veloxApi.listLaps();
    setLaps(list.laps);
    pushToast('ok', 'Tur kaydı günlüğe eklendi.');
  };

  const handleDeleteLap = async (id: string) => {
    await veloxApi.deleteLap(id);
    const list = await veloxApi.listLaps();
    setLaps(list.laps);
  };

  const navGroups = [
    {
      heading: 'GENEL',
      items: [{ id: 'overview' as NavTab, label: 'Pit Wall Özeti', icon: Cpu }],
    },
    {
      heading: 'DONANIM & KONFİG',
      items: [
        { id: 'hardware' as NavTab, label: 'USBasp & Bellek / PID', icon: SlidersHorizontal },
      ],
    },
    {
      heading: 'TESTLER (PRUEBAS)',
      items: [
        { id: 'sensors' as NavTab, label: 'Sensörler (16× QRE)', icon: Gauge },
        { id: 'motors' as NavTab, label: 'Motor & Tribün Güç', icon: Fan },
      ],
    },
    {
      heading: 'TELEMETRİ & PİSTLER',
      items: [
        { id: 'trace' as NavTab, label: 'İz Analizörü (PD)', icon: Pulse },
        { id: 'simulator' as NavTab, label: 'Pist Haritası & Sim', icon: MapTrifold },
        { id: 'laps' as NavTab, label: 'Tur Kronometresi', icon: Timer },
      ],
    },
  ];

  const thermalClass =
    thermalSeconds >= 45
      ? 'bg-red-500/20 border-red-500 text-red-200 animate-pulse'
      : thermalSeconds >= 35
        ? 'bg-amber-500/15 border-amber-400 text-amber-200'
        : 'bg-[#161f2b] border-[#263445] text-slate-300';

  return (
    <div className="min-h-screen flex flex-col bg-[#090d12] text-[#e6edf5]">
      {/* Persistent Pit-Wall Top Bar */}
      <header className="h-14 border-b border-[#222e3d] bg-[#0c1118] px-4 flex items-center justify-between gap-3 sticky top-0 z-30">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="lg:hidden p-1.5 rounded bg-[#161f2b] border border-[#263445] text-slate-200"
          >
            {mobileMenuOpen ? <X size={18} /> : <List size={18} />}
          </button>
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded bg-[#14e0c8] text-[#071316] flex items-center justify-center font-mono font-extrabold text-sm">
              V
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight leading-none text-white">
                VELOX <span className="text-[#14e0c8] font-mono text-xs font-semibold">ATLAS 1.4.3</span>
              </div>
              <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                TEAM TURQUOISE · SUPER APP
              </div>
            </div>
          </div>
        </div>

        {/* Center/Right Controls: Active Track Selector, 78M05 Thermal Timer, USBasp Quick Read */}
        <div className="flex items-center gap-2 sm:gap-3">
          {tracks.length > 0 && (
            <select
              value={activeTrackId}
              onChange={(e) => setActiveTrackId(e.target.value)}
              className="hidden md:block bg-[#111822] border border-[#263445] rounded-md px-2.5 py-1.5 text-xs font-mono text-slate-200 max-w-[280px]"
              title="Aktif Yarışma Pisti"
            >
              {tracks.map((tr) => (
                <option key={tr.id} value={tr.id}>
                  {tr.shortName} ({tr.widthMm / 10}×{tr.heightMm / 10})
                </option>
              ))}
            </select>
          )}

          {/* 78M05 45-Second Thermal Guard */}
          <button
            onClick={() => {
              if (thermalRunning) {
                setThermalRunning(false);
              } else {
                if (thermalSeconds >= 45) setThermalSeconds(0);
                setThermalRunning(true);
              }
            }}
            onDoubleClick={() => {
              setThermalRunning(false);
              setThermalSeconds(0);
            }}
            title="78M05 45 saniye ısınma koruma sayacı (Tek tık: Başlat/Duraklat · Çift tık: Sıfırla)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-mono tabular-nums cursor-pointer transition ${thermalClass}`}
          >
            <Flame size={14} weight="bold" className={thermalSeconds >= 35 ? 'text-amber-400' : 'text-slate-400'} />
            <span>78M05: {thermalSeconds}s/45s</span>
          </button>

          {/* USBasp Quick Read */}
          <button
            onClick={() => handleReadUsbAsp()}
            disabled={isBusyUsbAsp}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-bold hover:bg-[#2ef0d9] active:scale-[0.98] transition cursor-pointer disabled:opacity-50"
          >
            <Usb size={15} weight="bold" />
            <span className="hidden sm:inline">{isBusyUsbAsp ? 'Okunuyor...' : 'USBasp Oku'}</span>
          </button>
        </div>
      </header>

      {/* Main Body: Sidebar + Active Workspace */}
      <div className="flex-1 flex min-h-0">
        {/* Sidebar */}
        <aside
          className={`${
            mobileMenuOpen ? 'fixed inset-y-14 left-0 z-20 block' : 'hidden'
          } lg:block w-60 shrink-0 bg-[#0c1118] border-r border-[#222e3d] p-3 overflow-y-auto`}
        >
          <nav className="space-y-5">
            {navGroups.map((grp) => (
              <div key={grp.heading}>
                <div className="px-2.5 text-[10px] font-mono font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                  {grp.heading}
                </div>
                <div className="space-y-0.5">
                  {grp.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => {
                          setActiveTab(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[#14e0c8]/12 text-[#14e0c8] border border-[#14e0c8]/35 font-semibold'
                            : 'text-slate-300 hover:bg-[#141c27] hover:text-white border border-transparent'
                        }`}
                      >
                        <Icon size={16} weight={active ? 'bold' : 'regular'} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          {/* Hardware Status Footer in Sidebar */}
          <div className="mt-6 pt-4 border-t border-[#1d2836] px-2 space-y-1.5 text-[11px] font-mono">
            <div className="flex items-center justify-between text-slate-400">
              <span>MCU</span>
              <span className="text-slate-200">ATmega328P</span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Arayüz</span>
              <span className={usbaspStatus?.avrdudeFound ? 'text-emerald-400' : 'text-amber-400'}>
                {usbaspStatus?.avrdudeFound ? 'USBasp Ready' : 'Demo Mode'}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Batarya</span>
              <span className="text-[#14e0c8]">2S LiPo (7.4V)</span>
            </div>
          </div>
        </aside>

        {/* Active Module Viewport */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-[1440px] mx-auto">
            {activeTab === 'overview' && (
              <OverviewPage
                config={config}
                activeTrack={activeTrack}
                tracks={tracks}
                usbaspStatus={usbaspStatus}
                activeEeprom={activeEeprom}
                laps={laps}
                onNavigate={setActiveTab}
                onReadUsbAsp={() => handleReadUsbAsp()}
                isBusyUsbAsp={isBusyUsbAsp}
              />
            )}

            {activeTab === 'hardware' && (
              <HardwareUsbaspPage
                config={config}
                onUpdateConfig={handleUpdateConfig}
                usbaspStatus={usbaspStatus}
                onProbeUsbAsp={handleProbeUsbAsp}
                onReadUsbAsp={handleReadUsbAsp}
                onClearUsbAsp={handleClearUsbAsp}
                isBusyUsbAsp={isBusyUsbAsp}
                savedLogs={savedLogs}
                activeEeprom={activeEeprom}
                onSelectLog={handleSelectLog}
                onLoadSampleEeprom={handleLoadSampleEeprom}
                onUploadEepromBin={handleUploadEepromBin}
              />
            )}

            {activeTab === 'sensors' && (
              <SensorsPage
                config={config}
                activeEeprom={activeEeprom}
                onReadUsbAsp={() => handleReadUsbAsp()}
                onLoadSampleEeprom={handleLoadSampleEeprom}
                isBusyUsbAsp={isBusyUsbAsp}
              />
            )}

            {activeTab === 'motors' && (
              <MotorsTurbinePage
                config={config}
                activeEeprom={activeEeprom}
                onReadUsbAsp={() => handleReadUsbAsp()}
                onLoadSampleEeprom={handleLoadSampleEeprom}
                isBusyUsbAsp={isBusyUsbAsp}
              />
            )}

            {activeTab === 'trace' && (
              <TraceAnalyzerPage
                config={config}
                activeEeprom={activeEeprom}
                importedSimRun={importedSimRun}
                onReadUsbAsp={() => handleReadUsbAsp()}
                onLoadSampleEeprom={handleLoadSampleEeprom}
                isBusyUsbAsp={isBusyUsbAsp}
              />
            )}

            {activeTab === 'simulator' && (
              <TrackSimulatorPage
                config={config}
                tracks={tracks}
                activeTrack={activeTrack}
                onSelectTrack={setActiveTrackId}
                onSaveTrack={handleSaveTrack}
                onDeleteTrack={handleDeleteTrack}
                onSendRunToTrace={(run) => {
                  setImportedSimRun(run);
                  setActiveTab('trace');
                  pushToast('ok', `Simülasyon izi Analizöre aktarıldı (${run.frames.length} örnek).`);
                }}
                onSaveRunToLaps={async (run, track, battV) => {
                  await handleAddLap({
                    date: new Date().toISOString(),
                    trackId: track.id,
                    trackName: track.name,
                    lapTimeMs: run.lapTimeMs ?? run.totalTimeMs,
                    firmware: 'VELOX 2B Simülasyon',
                    velocityPwm: run.configSnapshot.BASE_VELOCITY_PWM,
                    impellerPwm: run.configSnapshot.IMPELLER_PWM,
                    kp: run.configSnapshot.KP,
                    kd: run.configSnapshot.KD,
                    batteryVoltage: battV,
                    batteryType: battV > 9 ? '3S' : '2S',
                    status: run.completedLap ? 'CLEAN' : 'DNF',
                    notes: `Simülasyon: ${run.label} · Ort ${run.avgSpeedMs} m/s · Çizgi %${run.onLinePct}`,
                  });
                }}
              />
            )}

            {activeTab === 'laps' && (
              <LapLogbookPage
                config={config}
                tracks={tracks}
                activeTrack={activeTrack}
                laps={laps}
                onAddLap={handleAddLap}
                onDeleteLap={handleDeleteLap}
              />
            )}
          </div>
        </main>
      </div>

      {/* Transient Notification Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-md border text-xs font-medium shadow-lg max-w-md ${
            toast.type === 'ok'
              ? 'bg-[#0e1f1d] border-[#14e0c8]/60 text-[#9bf7ec]'
              : toast.type === 'err'
                ? 'bg-[#211013] border-red-500/60 text-red-200'
                : 'bg-[#111926] border-sky-500/50 text-sky-200'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
