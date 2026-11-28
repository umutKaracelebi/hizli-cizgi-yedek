import { useState } from 'react';
import {
  Check,
  Code,
  Copy,
  Cpu,
  DownloadSimple,
  Lightning,
  PlugCharging,
  Trash,
  UploadSimple,
  Usb,
  Warning,
  Wrench,
} from '@phosphor-icons/react';
import {
  ATLAS_PINOUT,
  ATLAS_PRESETS,
  DEFAULT_ATLAS_CONFIG,
  TRACE_MODE_MENU,
  generateAtlasDefinesSnippet,
  validateAtlasConfig,
} from '../../shared/atlasSpecs.ts';
import type {
  AtlasConfig,
  EepromLogDecoded,
  EepromMode,
  SavedLogInfo,
  UsbAspStatus,
} from '../../shared/types.ts';
import { veloxApi } from '../lib/api.ts';

interface HardwareUsbaspPageProps {
  config: AtlasConfig;
  onUpdateConfig: (next: AtlasConfig) => void;
  usbaspStatus: UsbAspStatus | null;
  onProbeUsbAsp: (programmer: string, port: string) => Promise<void>;
  onReadUsbAsp: (programmer: string, port: string) => Promise<void>;
  onClearUsbAsp: (programmer: string, port: string) => Promise<void>;
  isBusyUsbAsp: boolean;
  savedLogs: SavedLogInfo[];
  activeEeprom: EepromLogDecoded | null;
  onSelectLog: (filename: string) => Promise<void>;
  onLoadSampleEeprom: (mode: EepromMode) => Promise<void>;
  onUploadEepromBin: (file: File) => Promise<void>;
}

type SubTab = 'usbasp' | 'config' | 'pinout';

export function HardwareUsbaspPage({
  config,
  onUpdateConfig,
  usbaspStatus,
  onProbeUsbAsp,
  onReadUsbAsp,
  onClearUsbAsp,
  isBusyUsbAsp,
  savedLogs,
  activeEeprom,
  onSelectLog,
  onLoadSampleEeprom,
  onUploadEepromBin,
}: HardwareUsbaspPageProps) {
  const [subTab, setSubTab] = useState<SubTab>('usbasp');
  const [programmer, setProgrammer] = useState('usbasp');
  const [port, setPort] = useState('');
  const [sketchTarget, setSketchTarget] = useState<'ATLAS_Takim' | 'ATLAS_1.4.3_TraceMode'>('ATLAS_Takim');
  const [compileResult, setCompileResult] = useState<{
    ok: boolean;
    flashBytes?: number;
    sramBytes?: number;
    hexPath?: string;
    sizeOutput?: string;
    flashOutput?: string;
    error?: string;
  } | null>(null);
  const [isCompiling, setIsCompiling] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [selectedTraceMenu, setSelectedTraceMenu] = useState<number>(1);
  const [showAllHex, setShowAllHex] = useState(false);

  const warnings = validateAtlasConfig(config);
  const snippet = generateAtlasDefinesSnippet(config);

  const handleField = (key: keyof AtlasConfig, raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    onUpdateConfig({ ...config, [key]: num });
  };

  const handleCompile = async (flash: boolean) => {
    if (flash) {
      const ok = window.confirm(
        `DİKKAT: ${sketchTarget} firmware'i USBasp üzerinden doğrudan ATmega328P'ye yüklenecek.\n\n• Tekerleklerin yerden kesik olduğundan emin olun.\n• USBasp hedef-besleme jumper'ı AÇIK ve pil takılı olmalı.\n\nDevam edilsin mi?`
      );
      if (!ok) return;
    }
    setIsCompiling(true);
    setCompileResult(null);
    try {
      const res = await veloxApi.compileFirmware({
        sketch: sketchTarget,
        config,
        flash,
        programmer,
      });
      setCompileResult(res);
    } catch (err: unknown) {
      setCompileResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Derleme/yükleme hatası',
      });
    } finally {
      setIsCompiling(false);
    }
  };

  const handleCopySnippet = () => {
    navigator.clipboard.writeText(snippet);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  const activeMenuObj = TRACE_MODE_MENU[selectedTraceMenu] ?? TRACE_MODE_MENU[0];
  const led0On = (activeMenuObj.id & 0b100) !== 0;
  const led2On = (activeMenuObj.id & 0b010) !== 0;
  const led1On = (activeMenuObj.id & 0b001) !== 0;

  return (
    <div className="space-y-5">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">Donanım, USBasp EEPROM & Parametre Yapılandırıcı</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            ATmega328P-AU · 6-pin ICSP (USBasp) · ATLS v1 1024 B EEPROM Çözücü & avr-gcc Derleyici
          </p>
        </div>
        <div className="flex bg-[#0f151e] border border-[#222e3d] rounded-md p-1 gap-1">
          {[
            { id: 'usbasp' as SubTab, label: 'USBasp & EEPROM (1024 B)' },
            { id: 'config' as SubTab, label: 'Parametreler & Derle/Yükle' },
            { id: 'pinout' as SubTab, label: 'Pin Haritası & LED Menüsü' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 rounded text-xs font-medium transition cursor-pointer ${
                subTab === t.id
                  ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                  : 'text-slate-300 hover:text-white hover:bg-[#161f2b]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: USBasp & EEPROM Bridge */}
      {subTab === 'usbasp' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left: USBasp Controls & Saved Logs */}
          <div className="xl:col-span-5 space-y-4">
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Usb size={18} weight="bold" className="text-[#14e0c8]" />
                  <h2 className="text-sm font-semibold text-white">USBasp Programlayıcı Köprüsü</h2>
                </div>
                <span
                  className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                    usbaspStatus?.connected
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  {usbaspStatus?.connected
                    ? `BAĞLI · ${usbaspStatus.mcuName ?? 'm328p'}`
                    : 'BEKLEMEDE'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    Programlayıcı (-c)
                  </label>
                  <select
                    value={programmer}
                    onChange={(e) => setProgrammer(e.target.value)}
                    className="w-full bg-[#090d12] border border-[#263445] rounded-md px-2.5 py-1.5 text-xs font-mono text-white"
                  >
                    <option value="usbasp">usbasp (ATLAS Standart)</option>
                    <option value="usbtiny">usbtiny (USBtinyISP)</option>
                    <option value="arduinoasisp">arduinoasisp (Arduino as ISP)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-400 mb-1">
                    Port (Opsiyonel)
                  </label>
                  <input
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="USBasp için boş bırak"
                    className="w-full bg-[#090d12] border border-[#263445] rounded-md px-2.5 py-1.5 text-xs font-mono text-white placeholder:text-slate-600"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onProbeUsbAsp(programmer, port)}
                  disabled={isBusyUsbAsp}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#161f2b] border border-[#2c3b4f] hover:border-[#14e0c8] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                >
                  <PlugCharging size={15} weight="bold" className="text-[#14e0c8]" />
                  <span>Bağlantı Test Et</span>
                </button>
                <button
                  onClick={() => onReadUsbAsp(programmer, port)}
                  disabled={isBusyUsbAsp}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#14e0c8] text-[#071316] font-semibold text-xs hover:bg-[#2ef0d9] cursor-pointer disabled:opacity-50"
                >
                  <DownloadSimple size={15} weight="bold" />
                  <span>{isBusyUsbAsp ? 'Okunuyor...' : 'EEPROM Oku (1024 B)'}</span>
                </button>
                <button
                  onClick={() => {
                    if (window.confirm('ATmega328P EEPROM (1024 byte) tamamen 0xFF ile temizlensin mi?')) {
                      onClearUsbAsp(programmer, port);
                    }
                  }}
                  disabled={isBusyUsbAsp}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 hover:bg-red-500/20 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Trash size={14} weight="bold" />
                  <span>EEPROM Temizle</span>
                </button>
              </div>

              {usbaspStatus?.error && (
                <div className="p-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  {usbaspStatus.error}
                </div>
              )}

              <div className="text-[11px] font-mono text-slate-400 bg-[#090d12] border border-[#1d2836] rounded p-2.5 space-y-1">
                <div className="truncate">
                  <span className="text-slate-500">avrdude:</span>{' '}
                  {usbaspStatus?.avrdudePath ?? 'Bulunamadı'}
                </div>
                <div className="truncate">
                  <span className="text-slate-500">avr-gcc:</span>{' '}
                  {usbaspStatus?.avrGccPath ?? 'Bulunamadı'}
                </div>
                <div>
                  <span className="text-slate-500">komut :</span> avrdude -c {programmer} -p m328p -U eeprom:r:atlas_log.bin:r
                </div>
              </div>
            </div>

            {/* Saved EEPROM .bin Archive & Sample Loader */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Kayıtlı EEPROM İzi (.bin)</h2>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#161f2b] border border-[#2a394b] hover:border-[#14e0c8] text-xs text-slate-200 cursor-pointer">
                  <UploadSimple size={14} weight="bold" />
                  <span>.bin Yükle</span>
                  <input
                    type="file"
                    accept=".bin,.eep"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onUploadEepromBin(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <span className="text-[11px] text-slate-500 self-center mr-1">Örnek Üret:</span>
                {[
                  { m: 2 as EepromMode, label: 'Mod 2 Kalibrasyon' },
                  { m: 1 as EepromMode, label: 'Mod 1 Sensör' },
                  { m: 3 as EepromMode, label: 'Mod 3 Konum' },
                  { m: 4 as EepromMode, label: 'Mod 4 Tribün' },
                ].map((s) => (
                  <button
                    key={s.m}
                    onClick={() => onLoadSampleEeprom(s.m)}
                    className="px-2 py-1 rounded bg-[#161f2b] hover:bg-[#1e2a3a] border border-[#263445] text-[11px] font-mono text-slate-300 cursor-pointer"
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                {savedLogs.map((log) => {
                  const isActive = activeEeprom?.sourceName === log.filename;
                  return (
                    <button
                      key={log.filename}
                      onClick={() => onSelectLog(log.filename)}
                      className={`w-full text-left p-2.5 rounded-md border transition cursor-pointer ${
                        isActive
                          ? 'bg-[#14e0c8]/10 border-[#14e0c8]/50'
                          : 'bg-[#0b1017] border-[#1d2836] hover:border-[#2c3c50]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-medium text-white truncate">
                          {log.filename}
                        </span>
                        <span className="text-[10px] font-mono text-[#14e0c8] shrink-0">
                          {log.count} kayıt
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 flex justify-between">
                        <span>{log.modeName}</span>
                        <span className="font-mono">{log.sizeBytes} B</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Decoded ATLS Header & 1024B Hex Memory Map */}
          <div className="xl:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  ATmega328P EEPROM Bellek Haritası (ATLS v1 Protokolü)
                </h2>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  {activeEeprom
                    ? `${activeEeprom.sourceName} · ${activeEeprom.sizeBytes} byte`
                    : 'Sol panelden bir .bin dosyası seçin veya USBasp ile okuyun'}
                </p>
              </div>
              {activeEeprom && (
                <button
                  onClick={() => setShowAllHex((v) => !v)}
                  className="px-2.5 py-1 rounded bg-[#161f2b] border border-[#263445] text-xs font-mono text-slate-300 hover:text-white cursor-pointer"
                >
                  {showAllHex ? 'İlk 256 Byte Göster' : 'Tüm 1024 Byte Göster'}
                </button>
              )}
            </div>

            {activeEeprom ? (
              <>
                {/* Decoded Header Fields */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-[#0b1017] border border-[#1d2836] rounded p-2.5">
                    <div className="text-[10px] font-mono text-slate-500">OFFSET 0..3 MAGIC</div>
                    <div className="text-sm font-mono font-bold text-[#14e0c8] mt-0.5">
                      '{activeEeprom.header.magic || '----'}' {activeEeprom.header.valid ? '(GEÇERLİ)' : '(BOŞ)'}
                    </div>
                  </div>
                  <div className="bg-[#0b1017] border border-[#1d2836] rounded p-2.5">
                    <div className="text-[10px] font-mono text-slate-500">OFFSET 5 MOD</div>
                    <div className="text-xs font-mono font-semibold text-white mt-0.5 truncate">
                      [{activeEeprom.header.mode}] {activeEeprom.header.modeName}
                    </div>
                  </div>
                  <div className="bg-[#0b1017] border border-[#1d2836] rounded p-2.5">
                    <div className="text-[10px] font-mono text-slate-500">OFFSET 6..7 KAYIT</div>
                    <div className="text-sm font-mono font-semibold text-white mt-0.5 tabular-nums">
                      {activeEeprom.header.count} × {activeEeprom.header.recordLength} B
                    </div>
                  </div>
                  <div className="bg-[#0b1017] border border-[#1d2836] rounded p-2.5">
                    <div className="text-[10px] font-mono text-slate-500">OFFSET 8..10 PERİYOT</div>
                    <div className="text-sm font-mono font-semibold text-amber-300 mt-0.5 tabular-nums">
                      {activeEeprom.header.periodMs} ms · {activeEeprom.header.invertSensorReads ? 'Siyah Çizgi' : 'Beyaz Çizgi'}
                    </div>
                  </div>
                </div>

                {/* Hex Dump Legend */}
                <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#14e0c8]/30 border border-[#14e0c8]" />
                    <span className="text-slate-300">0x000–0x00B: ATLS Başlık (12 B)</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-sky-500/20 border border-sky-400/60" />
                    <span className="text-slate-300">Aktif Kayıt Verisi</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-800 border border-slate-700" />
                    <span className="text-slate-400">Boş (0xFF)</span>
                  </span>
                </div>

                {/* Hex Grid */}
                <div className="bg-[#080b10] border border-[#1d2836] rounded-md p-3 font-mono text-[11px] overflow-x-auto max-h-[380px] overflow-y-auto">
                  {Array.from({
                    length: Math.ceil(
                      Math.min(activeEeprom.rawHex.length, showAllHex ? 1024 : 256) / 16
                    ),
                  }).map((_, row) => {
                    const start = row * 16;
                    const payloadEnd =
                      12 + activeEeprom.header.count * activeEeprom.header.recordLength;
                    const rowBytes = activeEeprom.rawHex.slice(start, start + 16);
                    return (
                      <div key={row} className="flex items-center gap-3 py-0.5 leading-tight">
                        <span className="text-slate-500 select-none w-10">
                          0x{start.toString(16).padStart(3, '0').toUpperCase()}
                        </span>
                        <div className="flex gap-1.5">
                          {rowBytes.map((hex, col) => {
                            const addr = start + col;
                            const isHeader = addr < 12;
                            const isPayload = addr >= 12 && addr < payloadEnd;
                            return (
                              <span
                                key={col}
                                className={`px-1 rounded ${
                                  isHeader
                                    ? 'bg-[#14e0c8]/20 text-[#14e0c8] font-semibold'
                                    : isPayload
                                      ? 'bg-sky-500/10 text-slate-200'
                                      : 'text-slate-600'
                                }`}
                              >
                                {hex}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-[#243244] rounded-lg">
                EEPROM verisi yüklenmedi.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Full ATLAS_Takim Parameter Configurator + avr-gcc Compile & Flash */}
      {subTab === 'config' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-8 space-y-4">
            {/* Presets Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {ATLAS_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => onUpdateConfig({ ...DEFAULT_ATLAS_CONFIG, ...preset.config })}
                  className="text-left p-3 rounded-lg bg-[#0f151e] border border-[#222e3d] hover:border-[#14e0c8]/60 transition cursor-pointer"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">{preset.name}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#14e0c8]/15 text-[#14e0c8]">
                      {preset.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">{preset.subtitle}</p>
                </button>
              ))}
            </div>

            {warnings.length > 0 && (
              <div className="space-y-1.5">
                {warnings.map((w, i) => (
                  <div
                    key={i}
                    className={`p-2.5 rounded-md border text-xs flex items-center gap-2 ${
                      w.severity === 'error'
                        ? 'bg-red-500/10 border-red-500/35 text-red-200'
                        : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                    }`}
                  >
                    <Warning size={15} weight="bold" className="shrink-0" />
                    <span>
                      <strong className="font-mono">{w.field}:</strong> {w.message}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Parameter Groups */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Group 1: PD & Speed */}
              <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
                <h3 className="text-xs font-mono uppercase tracking-wider text-[#14e0c8]">
                  PD Kontrol & Hız Sınırları
                </h3>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      ['KP', 'KP (Oransal)', 0.005],
                      ['KD', 'KD (Türev)', 0.01],
                      ['BASE_VELOCITY_PWM', 'Taban Hız PWM', 5],
                      ['MAX_VELOCITY_PWM', 'Maks Seçilebilir PWM', 5],
                      ['MIN_VELOCITY_PWM', 'Min Seçilebilir PWM', 5],
                      ['IMPELLER_PWM', 'Türbin Vakum PWM', 5],
                      ['CONTROL_MAX_PWM_FORWARD', 'Motor İleri Tavan', 5],
                      ['CONTROL_MAX_PWM_BACKWARD', 'Motor Geri Tavan', 5],
                      ['CONTROL_LOOP_PERIOD_US', 'Döngü Periyodu (µs)', 50],
                      ['STOP_BRAKE_TIME_MS', 'Fren Rampası (ms)', 25],
                    ] as Array<[keyof AtlasConfig, string, number]>
                  ).map(([field, label, step]) => (
                    <div key={field}>
                      <label className="block text-[11px] text-slate-400 mb-1">{label}</label>
                      <input
                        type="number"
                        step={step}
                        value={config[field]}
                        onChange={(e) => handleField(field, e.target.value)}
                        className="w-full bg-[#090d12] border border-[#263445] focus:border-[#14e0c8] outline-none rounded px-2.5 py-1.5 text-xs font-mono text-white tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Group 2: Dashed Line & Corner Recovery (27 Eyl) */}
              <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
                <h3 className="text-xs font-mono uppercase tracking-wider text-[#14e0c8]">
                  Kesikli Çizgi, Kesişim & Kurtarma (27 Eyl)
                </h3>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      ['OFFLINE_DASH_COAST_MS', 'Kesik Kör Devam (ms)', 10],
                      ['OFFLINE_DASH_CENTER_BAND', 'Kesik Merkez Bandı', 100],
                      ['OFFLINE_DASH_STEER_MAX', 'Kesik EMA Direksiyon', 20],
                      ['OFFLINE_DASH_REACQUIRE_BAND', 'Yeniden Yakalama Bandı', 100],
                      ['REACQUIRE_DAMP_MS', 'Yumuşatma Süresi (ms)', 10],
                      ['REACQUIRE_STEER_CLAMP', 'Yumuşatma Clamp PWM', 10],
                      ['OFFLINE_SEARCH_PWM', 'Arama Pivot PWM', 10],
                      ['OFFLINE_SEARCH_FIRST_MS', 'Arama 1. Faz (ms)', 10],
                      ['OFFLINE_SEARCH_MAX_MS', 'Toplam Arama Bütçe (ms)', 10],
                      ['OFFLINE_FAILSAFE_MS', 'Failsafe Tavanı (ms)', 50],
                      ['INTERSECTION_HOLD_TIME_MS', 'Kesişim Hold (ms)', 5],
                      ['INTERSECTION_MAX_MS', 'Kesişim Üst Sınır (ms)', 25],
                    ] as Array<[keyof AtlasConfig, string, number]>
                  ).map(([field, label, step]) => (
                    <div key={field}>
                      <label className="block text-[11px] text-slate-400 mb-1">{label}</label>
                      <input
                        type="number"
                        step={step}
                        value={config[field]}
                        onChange={(e) => handleField(field, e.target.value)}
                        className="w-full bg-[#090d12] border border-[#263445] focus:border-[#14e0c8] outline-none rounded px-2.5 py-1.5 text-xs font-mono text-white tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Right: avr-gcc Compile & USBasp Flash + Live C++ Defines */}
          <div className="xl:col-span-4 space-y-4">
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Wrench size={17} weight="bold" className="text-[#14e0c8]" />
                <h3 className="text-sm font-semibold text-white">avr-gcc Derle & USBasp ile Yükle</h3>
              </div>
              <p className="text-xs text-slate-400">
                Orijinal kaynak dosyalarına dokunulmaz; geçici kopyada parametreler yamalanıp
                ATmega328P için `.hex` derlenir.
              </p>

              <div>
                <label className="block text-[11px] font-mono text-slate-400 mb-1">
                  Hedef Firmware Sketch
                </label>
                <select
                  value={sketchTarget}
                  onChange={(e) =>
                    setSketchTarget(e.target.value as 'ATLAS_Takim' | 'ATLAS_1.4.3_TraceMode')
                  }
                  className="w-full bg-[#090d12] border border-[#263445] rounded-md px-2.5 py-1.5 text-xs font-mono text-white"
                >
                  <option value="ATLAS_Takim">ATLAS_Takim (Yarışma Sürümü · 5 Sekme)</option>
                  <option value="ATLAS_1.4.3_TraceMode">ATLAS_1.4.3 + TraceMode (EEPROM Debug · USB-TTL Yok)</option>
                </select>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={() => handleCompile(false)}
                  disabled={isCompiling}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#161f2b] border border-[#2b3b4e] hover:border-[#14e0c8] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <Cpu size={15} weight="bold" className="text-[#14e0c8]" />
                  <span>{isCompiling ? 'Derleniyor...' : 'Sadece Derle'}</span>
                </button>
                <button
                  onClick={() => handleCompile(true)}
                  disabled={isCompiling}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[#14e0c8] text-[#071316] font-semibold text-xs hover:bg-[#2ef0d9] cursor-pointer disabled:opacity-50"
                >
                  <Lightning size={15} weight="bold" />
                  <span>Derle & USBasp Yükle</span>
                </button>
              </div>

              {compileResult && (
                <div
                  className={`p-3 rounded-md border text-xs font-mono space-y-1.5 ${
                    compileResult.ok
                      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                      : 'bg-red-500/10 border-red-500/35 text-red-200'
                  }`}
                >
                  <div className="font-semibold">
                    {compileResult.ok ? 'DERLEME BAŞARILI' : 'HATA OLUŞTU'}
                  </div>
                  {compileResult.flashBytes !== undefined && (
                    <div>
                      Flash: {compileResult.flashBytes} B (%{Math.round((compileResult.flashBytes / 30720) * 100)}) · SRAM: {compileResult.sramBytes} B (%{Math.round(((compileResult.sramBytes ?? 0) / 2048) * 100)})
                    </div>
                  )}
                  {compileResult.error && (
                    <div className="whitespace-pre-wrap text-[11px]">{compileResult.error}</div>
                  )}
                  {compileResult.flashOutput && (
                    <div className="whitespace-pre-wrap text-[10px] text-slate-300 max-h-28 overflow-y-auto">
                      {compileResult.flashOutput}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-mono text-slate-300">
                  <Code size={15} className="text-[#14e0c8]" />
                  <span>ATLAS_Takim.ino #define Çıktısı</span>
                </div>
                <button
                  onClick={handleCopySnippet}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#161f2b] border border-[#263445] text-[11px] text-slate-200 hover:text-white cursor-pointer"
                >
                  {copiedCode ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                  <span>{copiedCode ? 'Kopyalandı' : 'Kopyala'}</span>
                </button>
              </div>
              <pre className="bg-[#080b10] border border-[#1d2836] rounded p-3 text-[10.5px] font-mono text-slate-300 overflow-x-auto max-h-72 overflow-y-auto">
                {snippet}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Hardware Pinout & Interactive TraceMode LED Menu */}
      {subTab === 'pinout' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4">
            <h2 className="text-sm font-semibold text-white mb-3">
              ATLAS Rev 1.4.3 Donanım Pin & Zamanlayıcı Haritası
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#222e3d] text-slate-400 font-mono text-[11px]">
                    <th className="py-2 pr-3">Alt Sistem</th>
                    <th className="py-2 pr-3">Pinler</th>
                    <th className="py-2 pr-3">Zamanlayıcı / Arayüz</th>
                    <th className="py-2">Teknik Not</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2431]">
                  {ATLAS_PINOUT.map((row) => (
                    <tr key={row.subsystem} className="hover:bg-[#131b26]">
                      <td className="py-2.5 pr-3 font-medium text-white">{row.subsystem}</td>
                      <td className="py-2.5 pr-3 font-mono text-[#14e0c8]">{row.pins}</td>
                      <td className="py-2.5 pr-3 font-mono text-slate-300">{row.timer}</td>
                      <td className="py-2.5 text-slate-400">{row.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="xl:col-span-5 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-white">
                TraceMode.ino (USB-TTL Olmadan) LED Menü Çözücü
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                SW2 ile test seç (0–7), SW1 ile onayla. Test bitince USBasp ile EEPROM oku!
              </p>
            </div>

            {/* Interactive Virtual LED Indicators */}
            <div className="bg-[#090d12] border border-[#1d2836] rounded-lg p-4 flex items-center justify-around">
              {[
                { label: 'LED0 (PD2)', bit: '4', on: led0On },
                { label: 'LED2 (PB5)', bit: '2', on: led2On },
                { label: 'LED1 (PB0)', bit: '1', on: led1On },
              ].map((led) => (
                <div key={led.label} className="flex flex-col items-center gap-1.5">
                  <div
                    className={`w-7 h-7 rounded-full border-2 transition ${
                      led.on
                        ? 'bg-[#14e0c8] border-[#7ff7ea] shadow-[0_0_16px_rgba(20,224,200,0.7)]'
                        : 'bg-[#161f2b] border-[#2a394b]'
                    }`}
                  />
                  <span className="text-[11px] font-mono text-slate-300">{led.label}</span>
                  <span className="text-[10px] font-mono text-slate-500">Değer: {led.bit}</span>
                </div>
              ))}
            </div>

            <div className="space-y-1.5">
              {TRACE_MODE_MENU.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setSelectedTraceMenu(item.id)}
                  className={`w-full text-left p-2.5 rounded-md border text-xs transition cursor-pointer ${
                    selectedTraceMenu === item.id
                      ? 'bg-[#14e0c8]/12 border-[#14e0c8]/50'
                      : 'bg-[#0b1017] border-[#1d2836] hover:border-[#2a394b]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">
                      [{item.id}] {item.title}
                    </span>
                    <span className="font-mono text-[10px] text-[#14e0c8]">
                      {item.eeprom ? `EEPROM Mod ${item.mode}` : 'Canlı LED'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">{item.desc}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
