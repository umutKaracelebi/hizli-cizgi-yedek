import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pulse,
  ArrowCounterClockwise,
  DownloadSimple,
  Eye,
  EyeSlash,
  FloppyDisk,
  MapTrifold,
  Pause,
  PencilSimpleLine,
  Play,
  Plus,
  Trash,
  UploadSimple,
} from '@phosphor-icons/react';
import { ATLAS_HARDWARE } from '../../shared/atlasSpecs.ts';
import { runAtlasSimulation } from '../../shared/simulator.ts';
import type {
  AtlasConfig,
  ControlStateLabel,
  SimulationRunSummary,
  TrackDefinition,
} from '../../shared/types.ts';

interface TrackSimulatorPageProps {
  config: AtlasConfig;
  tracks: TrackDefinition[];
  activeTrack: TrackDefinition | null;
  onSelectTrack: (trackId: string) => void;
  onSaveTrack: (track: TrackDefinition) => Promise<void>;
  onDeleteTrack: (trackId: string) => Promise<void>;
  onSendRunToTrace: (run: SimulationRunSummary) => void;
  onSaveRunToLaps: (run: SimulationRunSummary, track: TrackDefinition, batteryV: number) => Promise<void>;
}

const RUN_COLORS = ['#14e0c8', '#f59e0b', '#38bdf8', '#f43f5e', '#a3e635'];

const STATE_BADGE_LABELS: Record<ControlStateLabel, { label: string; cls: string }> = {
  PID: { label: 'PID TAKİP', cls: 'bg-[#14e0c8]/15 text-[#14e0c8] border-[#14e0c8]/40' },
  INTERSECTION: { label: 'KESİŞİM DÜZ', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/40' },
  DASH_COAST: { label: 'KESİK KÖR DEVAM', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
  TURN_BRIDGE: { label: 'VİRAJ KÖPRÜ', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/40' },
  SEARCH: { label: 'YERİNDE ARAMA', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' },
  SEARCH_TRACK: { label: 'GEÇİCİ TAKİP', cls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/40' },
  DAMPING: { label: 'YUMUŞATMA', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
  BRAKE: { label: 'MANDALLI FREN', cls: 'bg-red-500/15 text-red-300 border-red-500/40' },
  LOCKED: { label: 'KİLİT', cls: 'bg-red-500/20 text-red-200 border-red-500/50' },
};

function colorBySpeed(speedMs: number): string {
  const ratio = Math.max(0, Math.min(1, (speedMs - 0.3) / 1.7));
  if (ratio < 0.5) {
    const r = Math.round(239 + (245 - 239) * (ratio * 2));
    const g = Math.round(68 + (158 - 68) * (ratio * 2));
    const b = Math.round(68 + (11 - 68) * (ratio * 2));
    return `rgb(${r},${g},${b})`;
  }
  const t = (ratio - 0.5) * 2;
  const r = Math.round(245 + (20 - 245) * t);
  const g = Math.round(158 + (224 - 158) * t);
  const b = Math.round(11 + (200 - 11) * t);
  return `rgb(${r},${g},${b})`;
}

function colorByError(err: number): string {
  const a = Math.min(1, Math.abs(err) / 5000);
  if (a < 0.35) return '#14e0c8';
  if (a < 0.7) return '#f59e0b';
  return '#ef4444';
}

export function TrackSimulatorPage({
  config,
  tracks,
  activeTrack,
  onSelectTrack,
  onSaveTrack,
  onDeleteTrack,
  onSendRunToTrace,
  onSaveRunToLaps,
}: TrackSimulatorPageProps) {
  const [viewMode, setViewMode] = useState<'sim' | 'studio'>('sim');

  // Simulator tuning controls (initialized from active ATLAS config)
  const [simPwm, setSimPwm] = useState(config.BASE_VELOCITY_PWM);
  const [simKp, setSimKp] = useState(config.KP);
  const [simKd, setSimKd] = useState(config.KD);
  const [simImpeller, setSimImpeller] = useState(config.IMPELLER_PWM);
  const [simDashMs, setSimDashMs] = useState(config.OFFLINE_DASH_COAST_MS);
  const [batteryV, setBatteryV] = useState(8.2);
  const [colorMode, setColorMode] = useState<'run' | 'speed' | 'error'>('speed');
  const [showZones, setShowZones] = useState(true);

  // Stored simulation runs for multi-overlay comparison (Barrera.ino "Pistas cargadas")
  const [runs, setRuns] = useState<SimulationRunSummary[]>([]);
  const [visibleRunIds, setVisibleRunIds] = useState<Record<string, boolean>>({});
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(true);
  const [playRate, setPlayRate] = useState(1);
  const [frameCursor, setFrameCursor] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Auto-run an initial baseline simulation whenever activeTrack changes and no runs exist for it
  const trackRuns = useMemo(
    () => runs.filter((r) => activeTrack && r.trackId === activeTrack.id),
    [runs, activeTrack]
  );

  useEffect(() => {
    if (!activeTrack) return;
    if (trackRuns.length === 0) {
      const initial = runAtlasSimulation(
        activeTrack,
        {
          ...config,
          BASE_VELOCITY_PWM: simPwm,
          KP: simKp,
          KD: simKd,
          IMPELLER_PWM: simImpeller,
          OFFLINE_DASH_COAST_MS: simDashMs,
        },
        { batteryVoltage: batteryV, maxSimTimeMs: 28000 },
        { label: `Referans PWM ${simPwm}`, color: RUN_COLORS[0] }
      );
      setRuns((prev) => [initial, ...prev]);
      setVisibleRunIds((prev) => ({ ...prev, [initial.id]: true }));
      setActiveRunId(initial.id);
      setFrameCursor(0);
      setIsPlaying(true);
    } else if (!activeRunId || !trackRuns.some((r) => r.id === activeRunId)) {
      setActiveRunId(trackRuns[0].id);
      setFrameCursor(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack?.id]);

  const activeRun = useMemo(
    () => trackRuns.find((r) => r.id === activeRunId) ?? trackRuns[0] ?? null,
    [trackRuns, activeRunId]
  );

  const handleRunSimulation = () => {
    if (!activeTrack) return;
    const color = RUN_COLORS[trackRuns.length % RUN_COLORS.length];
    const next = runAtlasSimulation(
      activeTrack,
      {
        ...config,
        BASE_VELOCITY_PWM: simPwm,
        KP: simKp,
        KD: simKd,
        IMPELLER_PWM: simImpeller,
        OFFLINE_DASH_COAST_MS: simDashMs,
      },
      { batteryVoltage: batteryV, maxSimTimeMs: 28000 },
      {
        label: `Koşu #${trackRuns.length + 1} · PWM ${simPwm} · KP ${simKp.toFixed(3)}`,
        color,
      }
    );
    setRuns((prev) => [next, ...prev]);
    setVisibleRunIds((prev) => ({ ...prev, [next.id]: true }));
    setActiveRunId(next.id);
    setFrameCursor(0);
    setIsPlaying(true);
  };

  // Playback animation loop
  useEffect(() => {
    if (viewMode !== 'sim' || !isPlaying || !activeRun || activeRun.frames.length < 2) return;
    let rafId = 0;
    let lastTs = performance.now();
    let accMs = 0;

    const tick = (now: number) => {
      const dt = Math.min(80, now - lastTs);
      lastTs = now;
      accMs += dt * playRate;
      // Each frame is ~10 ms
      const advance = Math.floor(accMs / 10);
      if (advance > 0) {
        accMs -= advance * 10;
        setFrameCursor((prev) => {
          const next = prev + advance;
          if (next >= activeRun.frames.length - 1) {
            setIsPlaying(false);
            return activeRun.frames.length - 1;
          }
          return next;
        });
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [viewMode, isPlaying, playRate, activeRun]);

  const currentFrame = activeRun
    ? activeRun.frames[Math.min(frameCursor, Math.max(0, activeRun.frames.length - 1))] ?? null
    : null;

  // Render 2D Track + Multi-Run Trajectories + Live ATLAS 1.4.3 Robot on Canvas
  useEffect(() => {
    if (viewMode !== 'sim' || !activeTrack || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 720;
    const cssH = canvas.clientHeight || 560;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#080c12';
    ctx.fillRect(0, 0, cssW, cssH);

    const pad = 28;
    const scale = Math.min(
      (cssW - pad * 2) / activeTrack.widthMm,
      (cssH - pad * 2) / activeTrack.heightMm
    );
    const offX = (cssW - activeTrack.widthMm * scale) / 2;
    const offY = (cssH - activeTrack.heightMm * scale) / 2;

    const tx = (xMm: number) => offX + xMm * scale;
    const ty = (yMm: number) => offY + yMm * scale;

    // Track board surface (high-contrast dark-adapted mat or subtle paper board)
    ctx.fillStyle = '#111824';
    ctx.strokeStyle = '#263447';
    ctx.lineWidth = 1.5;
    ctx.fillRect(tx(0), ty(0), activeTrack.widthMm * scale, activeTrack.heightMm * scale);
    ctx.strokeRect(tx(0), ty(0), activeTrack.widthMm * scale, activeTrack.heightMm * scale);

    // 200 mm grid
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.lineWidth = 1;
    for (let gx = 200; gx < activeTrack.widthMm; gx += 200) {
      ctx.beginPath();
      ctx.moveTo(tx(gx), ty(0));
      ctx.lineTo(tx(gx), ty(activeTrack.heightMm));
      ctx.stroke();
    }
    for (let gy = 200; gy < activeTrack.heightMm; gy += 200) {
      ctx.beginPath();
      ctx.moveTo(tx(0), ty(gy));
      ctx.lineTo(tx(activeTrack.widthMm), ty(gy));
      ctx.stroke();
    }

    // Track lines (exact 20 mm physical width scaled cleanly)
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#d8e3ef';
    ctx.lineWidth = Math.max(2.4, activeTrack.lineWidthMm * scale);
    for (const pl of activeTrack.polylines) {
      if (pl.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(tx(pl[0][0]), ty(pl[0][1]));
      for (let i = 1; i < pl.length; i++) {
        ctx.lineTo(tx(pl[i][0]), ty(pl[i][1]));
      }
      ctx.stroke();
    }

    // Track markers (e.g., Fibonacci 2027 2x2 cm squares)
    if (activeTrack.markers?.length) {
      ctx.fillStyle = '#cbd5e1';
      for (const m of activeTrack.markers) {
        ctx.fillRect(tx(m.x), ty(m.y), Math.max(2, m.w * scale), Math.max(2, m.h * scale));
      }
    }

    // Critical zones overlay
    if (showZones && activeTrack.zones) {
      for (const z of activeTrack.zones) {
        const col =
          z.severity === 'critical'
            ? 'rgba(239,68,68,0.65)'
            : z.severity === 'warning'
              ? 'rgba(245,158,11,0.55)'
              : 'rgba(20,224,200,0.45)';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(tx(z.x), ty(z.y), z.radiusMm * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Start pose gate arrow
    {
      const sx = tx(activeTrack.startPose.x);
      const sy = ty(activeTrack.startPose.y);
      const rad = (activeTrack.startPose.headingDeg * Math.PI) / 180;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(rad);
      ctx.strokeStyle = '#22c55e';
      ctx.fillStyle = '#22c55e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(0, 11);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(4, -5);
      ctx.lineTo(4, 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Draw all visible simulated run trajectories
    for (const run of trackRuns) {
      if (!visibleRunIds[run.id] || run.frames.length < 2) continue;
      const isFocused = activeRun?.id === run.id;
      const maxIdx = isFocused ? Math.min(frameCursor, run.frames.length - 1) : run.frames.length - 1;

      // Subtle full-path preview for focused run while animating
      if (isFocused && maxIdx < run.frames.length - 1) {
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.32;
        for (let i = 1; i < run.frames.length; i++) {
          const prev = run.frames[i - 1];
          const cur = run.frames[i];
          if (colorMode === 'speed') ctx.strokeStyle = colorBySpeed(cur.speedMs);
          else if (colorMode === 'error') ctx.strokeStyle = cur.onLine ? colorByError(cur.error) : '#ef4444';
          else ctx.strokeStyle = run.color;
          ctx.beginPath();
          ctx.moveTo(tx(prev.xMm), ty(prev.yMm));
          ctx.lineTo(tx(cur.xMm), ty(cur.yMm));
          ctx.stroke();
        }
      }

      ctx.lineWidth = isFocused ? 2.8 : 1.6;
      ctx.lineCap = 'round';
      for (let i = 1; i <= maxIdx; i++) {
        const prev = run.frames[i - 1];
        const cur = run.frames[i];
        if (colorMode === 'speed') ctx.strokeStyle = colorBySpeed(cur.speedMs);
        else if (colorMode === 'error') ctx.strokeStyle = cur.onLine ? colorByError(cur.error) : '#ef4444';
        else ctx.strokeStyle = run.color;

        ctx.globalAlpha = isFocused ? 0.96 : 0.45;
        ctx.beginPath();
        ctx.moveTo(tx(prev.xMm), ty(prev.yMm));
        ctx.lineTo(tx(cur.xMm), ty(cur.yMm));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Draw live ATLAS Rev 1.4.3 robot footprint at currentFrame
    if (currentFrame) {
      const rx = tx(currentFrame.xMm);
      const ry = ty(currentFrame.yMm);
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(currentFrame.headingRad);

      const bodyLen = 210 * scale;
      const bodyWid = 140 * scale;
      const sensorX = ATLAS_HARDWARE.sensorForwardOffsetMm * scale;
      const sensorHalfSpan = (ATLAS_HARDWARE.sensorSpanMm / 2) * scale;

      // Chassis body (rear axle at 0,0, nose forward +x)
      ctx.fillStyle = 'rgba(15, 23, 34, 0.92)';
      ctx.strokeStyle = '#14e0c8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(-55 * scale, -bodyWid / 2, bodyLen * 0.72, bodyWid, 4);
      ctx.fill();
      ctx.stroke();

      // Rear wheels
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      const wheelW = 36 * scale;
      const wheelH = 14 * scale;
      ctx.fillRect(-wheelW / 2, -bodyWid / 2 - wheelH * 0.5, wheelW, wheelH);
      ctx.fillRect(-wheelW / 2, bodyWid / 2 - wheelH * 0.5, wheelW, wheelH);

      // Suction turbine ring
      ctx.strokeStyle = currentFrame.pwmImp > 20 ? '#14e0c8' : '#475569';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(16 * scale, 0, 22 * scale, 0, Math.PI * 2);
      ctx.stroke();

      // Sensor bar bridge & 16 QRE1113GR sensor dots
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = Math.max(2, 10 * scale);
      ctx.beginPath();
      ctx.moveTo(sensorX, -sensorHalfSpan - 3);
      ctx.lineTo(sensorX, sensorHalfSpan + 3);
      ctx.stroke();

      for (let i = 0; i < 16; i++) {
        const sy = (i - 7.5) * ATLAS_HARDWARE.sensorPitchMm * scale;
        const val = currentFrame.sensors[i] ?? 0;
        ctx.fillStyle = val > 25 ? '#14e0c8' : '#334155';
        ctx.beginPath();
        ctx.arc(sensorX, sy, Math.max(1.4, 2.2 * scale), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    // Scale footer annotation
    ctx.fillStyle = '#64748b';
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillText(
      `${activeTrack.widthMm / 10} × ${activeTrack.heightMm / 10} cm · Çizgi: ${activeTrack.lineWidthMm} mm · Uzunluk: ${(activeTrack.lengthMm / 1000).toFixed(2)} m`,
      tx(0),
      ty(activeTrack.heightMm) + 18
    );
  }, [viewMode, activeTrack, trackRuns, visibleRunIds, activeRun, frameCursor, currentFrame, colorMode, showZones]);

  // =================== EXTENSIBLE TRACK STUDIO STATE ===================
  const [editorName, setEditorName] = useState('Yeni Antrenman Pisti');
  const [editorCategory, setEditorCategory] = useState('Özel');
  const [editorWidthCm, setEditorWidthCm] = useState(200);
  const [editorHeightCm, setEditorHeightCm] = useState(200);
  const [editorPolylines, setEditorPolylines] = useState<[number, number][][]>([
    [
      [400, 1600],
      [1600, 1600],
      [1600, 400],
      [400, 400],
      [400, 1600],
    ],
  ]);
  const [editorStart, setEditorStart] = useState({ x: 1000, y: 1600, headingDeg: 0 });
  const [editorClickMode, setEditorClickMode] = useState<'point' | 'start'>('point');
  const studioCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const handleStudioCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = studioCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const wMm = editorWidthCm * 10;
    const hMm = editorHeightCm * 10;
    const pad = 24;
    const scale = Math.min((rect.width - pad * 2) / wMm, (rect.height - pad * 2) / hMm);
    const offX = (rect.width - wMm * scale) / 2;
    const offY = (rect.height - hMm * scale) / 2;
    const xMm = Math.round(((px - offX) / scale) / 25) * 25; // snap to 2.5 cm grid
    const yMm = Math.round(((py - offY) / scale) / 25) * 25;
    if (xMm < 0 || xMm > wMm || yMm < 0 || yMm > hMm) return;

    if (editorClickMode === 'start') {
      setEditorStart((prev) => ({ ...prev, x: xMm, y: yMm }));
      return;
    }

    setEditorPolylines((prev) => {
      if (prev.length === 0) return [[[xMm, yMm]]];
      const next = prev.map((pl) => [...pl]);
      next[next.length - 1].push([xMm, yMm]);
      return next;
    });
  };

  useEffect(() => {
    if (viewMode !== 'studio' || !studioCanvasRef.current) return;
    const canvas = studioCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 640;
    const cssH = canvas.clientHeight || 480;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#080c12';
    ctx.fillRect(0, 0, cssW, cssH);

    const wMm = editorWidthCm * 10;
    const hMm = editorHeightCm * 10;
    const pad = 24;
    const scale = Math.min((cssW - pad * 2) / wMm, (cssH - pad * 2) / hMm);
    const offX = (cssW - wMm * scale) / 2;
    const offY = (cssH - hMm * scale) / 2;
    const tx = (v: number) => offX + v * scale;
    const ty = (v: number) => offY + v * scale;

    ctx.fillStyle = '#111824';
    ctx.strokeStyle = '#2a394b';
    ctx.lineWidth = 1.5;
    ctx.fillRect(tx(0), ty(0), wMm * scale, hMm * scale);
    ctx.strokeRect(tx(0), ty(0), wMm * scale, hMm * scale);

    ctx.strokeStyle = 'rgba(148,163,184,0.09)';
    ctx.lineWidth = 1;
    for (let x = 200; x < wMm; x += 200) {
      ctx.beginPath();
      ctx.moveTo(tx(x), ty(0));
      ctx.lineTo(tx(x), ty(hMm));
      ctx.stroke();
    }
    for (let y = 200; y < hMm; y += 200) {
      ctx.beginPath();
      ctx.moveTo(tx(0), ty(y));
      ctx.lineTo(tx(wMm), ty(y));
      ctx.stroke();
    }

    editorPolylines.forEach((pl, pIdx) => {
      if (pl.length >= 2) {
        ctx.strokeStyle = pIdx === editorPolylines.length - 1 ? '#14e0c8' : '#d8e3ef';
        ctx.lineWidth = Math.max(2.5, 20 * scale);
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(tx(pl[0][0]), ty(pl[0][1]));
        for (let i = 1; i < pl.length; i++) ctx.lineTo(tx(pl[i][0]), ty(pl[i][1]));
        ctx.stroke();
      }
      ctx.fillStyle = '#f59e0b';
      for (const pt of pl) {
        ctx.beginPath();
        ctx.arc(tx(pt[0]), ty(pt[1]), 4, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Start marker
    ctx.save();
    ctx.translate(tx(editorStart.x), ty(editorStart.y));
    ctx.rotate((editorStart.headingDeg * Math.PI) / 180);
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(-7, -6);
    ctx.lineTo(-7, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }, [viewMode, editorWidthCm, editorHeightCm, editorPolylines, editorStart]);

  const handleSaveNewTrack = async () => {
    const validPls = editorPolylines.filter((pl) => pl.length >= 2);
    if (validPls.length === 0) return;
    let lengthMm = 0;
    for (const pl of validPls) {
      for (let i = 0; i < pl.length - 1; i++) {
        lengthMm += Math.hypot(pl[i + 1][0] - pl[i][0], pl[i + 1][1] - pl[i][1]);
      }
    }
    const slug =
      editorName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || `pist-${Date.now()}`;
    const newTrack: TrackDefinition = {
      id: `${slug}-${Date.now().toString().slice(-4)}`,
      name: `${editorName} (${editorWidthCm}×${editorHeightCm} cm)`,
      shortName: editorName,
      category: editorCategory,
      season: '2026',
      widthMm: editorWidthCm * 10,
      heightMm: editorHeightCm * 10,
      lineWidthMm: 20,
      surface: 'white',
      lineColor: 'black',
      lengthMm: Math.round(lengthMm),
      startPose: editorStart,
      description: 'VELOX Pist Stüdyosu ile oluşturulan özel pist.',
      polylines: validPls,
      markers: [],
      zones: [],
      isCustom: true,
    };
    await onSaveTrack(newTrack);
    onSelectTrack(newTrack.id);
    setViewMode('sim');
  };

  const handleImportTrackJson = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as TrackDefinition;
        if (parsed.name && Array.isArray(parsed.polylines)) {
          await onSaveTrack({ ...parsed, isCustom: true });
          onSelectTrack(parsed.id);
        }
      } catch {
        // invalid JSON
      }
    };
    reader.readAsText(file);
  };

  const stateBadge = currentFrame ? STATE_BADGE_LABELS[currentFrame.state] : null;

  return (
    <div className="space-y-4">
      {/* Header + Sub-mode switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222e3d] pb-3">
        <div>
          <h1 className="text-xl font-bold text-white">
            Pist Haritası, 2B Fizik Simülatörü & Pist Stüdyosu
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            ATLAS_Takim <code className="font-mono text-slate-300">RunControl.ino</code> birebir kontrol çekirdeği · Çoklu koşu XY karşılaştırma · Genişletilebilir pist kataloğu
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex bg-[#0f151e] border border-[#222e3d] rounded-md p-1 gap-1">
            <button
              onClick={() => setViewMode('sim')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
                viewMode === 'sim'
                  ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <MapTrifold size={14} weight="bold" />
              <span>Simülatör & XY Harita</span>
            </button>
            <button
              onClick={() => setViewMode('studio')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
                viewMode === 'studio'
                  ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <PencilSimpleLine size={14} weight="bold" />
              <span>Pist Kütüphanesi & Yeni Pist ({tracks.length})</span>
            </button>
          </div>
        </div>
      </div>

      {/* =================== MODE 1: SIMULATOR & XY MAP =================== */}
      {viewMode === 'sim' && activeTrack && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left / Center: Interactive 2D Track Canvas & Live HUD */}
          <div className="xl:col-span-8 space-y-3">
            {/* Live Telemetry Strip above canvas */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <div>
                  <span className="text-slate-500">Süre: </span>
                  <span className="text-white font-semibold">
                    {currentFrame ? (currentFrame.tMs / 1000).toFixed(2) : '0.00'}s
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Hız: </span>
                  <span className="text-[#14e0c8] font-semibold">
                    {currentFrame ? currentFrame.speedMs.toFixed(2) : '0.00'} m/s
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">PWM L/R: </span>
                  <span className="text-slate-200">
                    {currentFrame ? `${currentFrame.pwmL}/${currentFrame.pwmR}` : '0/0'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Hata: </span>
                  <span className="text-amber-300">
                    {currentFrame
                      ? currentFrame.onLine
                        ? `${currentFrame.error >= 0 ? '+' : ''}${currentFrame.error}`
                        : 'OFF'
                      : '0'}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {stateBadge && (
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${stateBadge.cls}`}>
                    {stateBadge.label}
                  </span>
                )}
                <select
                  value={colorMode}
                  onChange={(e) => setColorMode(e.target.value as 'run' | 'speed' | 'error')}
                  className="bg-[#090d12] border border-[#263445] rounded px-2 py-1 text-[11px] font-mono text-slate-200"
                >
                  <option value="speed">Renk: Hız (m/s)</option>
                  <option value="error">Renk: Çizgi Hatası</option>
                  <option value="run">Renk: Koşu Rengi</option>
                </select>
                <label className="flex items-center gap-1 text-[11px] text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showZones}
                    onChange={(e) => setShowZones(e.target.checked)}
                    className="accent-[#14e0c8]"
                  />
                  <span>Bölgeler</span>
                </label>
              </div>
            </div>

            {/* 2D Canvas */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-2">
              <canvas ref={canvasRef} className="w-full h-[540px] rounded block" />
            </div>

            {/* Playback & 16-Sensor Live Strip */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  onClick={() => {
                    if (activeRun && frameCursor >= activeRun.frames.length - 1) {
                      setFrameCursor(0);
                      setIsPlaying(true);
                    } else {
                      setIsPlaying((p) => !p);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#14e0c8] text-[#071316] text-xs font-semibold cursor-pointer"
                >
                  {isPlaying ? <Pause size={14} weight="bold" /> : <Play size={14} weight="bold" />}
                  <span>{isPlaying ? 'Duraklat' : 'Oynat'}</span>
                </button>
                <button
                  onClick={() => {
                    setFrameCursor(0);
                    setIsPlaying(true);
                  }}
                  className="p-1.5 rounded bg-[#161f2b] border border-[#2a394b] text-slate-300 hover:text-white cursor-pointer"
                  title="Başa Sar"
                >
                  <ArrowCounterClockwise size={15} />
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, (activeRun?.frames.length ?? 1) - 1)}
                  value={frameCursor}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setFrameCursor(Number(e.target.value));
                  }}
                  className="flex-1 min-w-[140px]"
                />
                <div className="flex gap-1">
                  {[0.5, 1, 2, 4].map((r) => (
                    <button
                      key={r}
                      onClick={() => setPlayRate(r)}
                      className={`px-2 py-1 rounded text-[11px] font-mono cursor-pointer ${
                        playRate === r
                          ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                          : 'bg-[#161f2b] text-slate-300'
                      }`}
                    >
                      {r}×
                    </button>
                  ))}
                </div>
              </div>

              {/* 16-Channel Mini Sensor Array Visual */}
              {currentFrame && (
                <div className="flex items-center gap-2 pt-1.5 border-t border-[#1d2836]">
                  <span className="text-[10px] font-mono text-slate-500 shrink-0">16× QRE1113GR:</span>
                  <div className="grid grid-cols-16 gap-1 flex-1">
                    {currentFrame.sensors.map((v, i) => (
                      <div
                        key={i}
                        className="h-3.5 rounded-xs border border-[#1d2836]"
                        style={{
                          backgroundColor:
                            v > 25 ? `rgba(20,224,200,${0.25 + (v / 255) * 0.75})` : '#0b1017',
                        }}
                        title={`S${i}: ${v}`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Rail: Simulation Tuning + Loaded Runs Comparison + Critical Zones */}
          <div className="xl:col-span-4 space-y-4">
            {/* Run Config Panel */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-mono uppercase tracking-wider text-[#14e0c8]">
                  ATLAS 1.4.3 Simülasyon Ayarları
                </h2>
                <span className="text-[11px] font-mono text-slate-400">750 µs PD</span>
              </div>

              <div className="space-y-2.5">
                <div>
                  <div className="flex justify-between text-xs font-mono mb-0.5">
                    <span className="text-slate-300">Taban Hız (BASE_VELOCITY_PWM)</span>
                    <span className="text-[#14e0c8]">{simPwm} PWM</span>
                  </div>
                  <input
                    type="range"
                    min={60}
                    max={175}
                    step={5}
                    value={simPwm}
                    onChange={(e) => setSimPwm(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <div className="flex justify-between text-[11px] font-mono mb-0.5">
                      <span className="text-slate-400">KP</span>
                      <span className="text-white">{simKp.toFixed(3)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.02}
                      max={0.12}
                      step={0.002}
                      value={simKp}
                      onChange={(e) => setSimKp(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] font-mono mb-0.5">
                      <span className="text-slate-400">KD</span>
                      <span className="text-white">{simKd.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={0.9}
                      step={0.02}
                      value={simKd}
                      onChange={(e) => setSimKd(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <div className="flex justify-between text-[11px] font-mono mb-0.5">
                      <span className="text-slate-400">Türbin Vakum</span>
                      <span className="text-white">{simImpeller}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={215}
                      step={5}
                      value={simImpeller}
                      onChange={(e) => setSimImpeller(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] font-mono mb-0.5">
                      <span className="text-slate-400">Kesik Kör (ms)</span>
                      <span className="text-white">{simDashMs} ms</span>
                    </div>
                    <input
                      type="range"
                      min={100}
                      max={350}
                      step={10}
                      value={simDashMs}
                      onChange={(e) => setSimDashMs(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs pt-1">
                  <span className="text-slate-400">Pil Gerilimi:</span>
                  <div className="flex gap-1">
                    {[
                      { v: 8.4, lbl: '2S 8.4V' },
                      { v: 8.1, lbl: '2S 8.1V' },
                      { v: 11.4, lbl: '3S 11.4V' },
                    ].map((b) => (
                      <button
                        key={b.v}
                        onClick={() => setBatteryV(b.v)}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer ${
                          batteryV === b.v
                            ? 'bg-[#14e0c8] text-[#071316] font-semibold'
                            : 'bg-[#161f2b] text-slate-300'
                        }`}
                      >
                        {b.lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button
                onClick={handleRunSimulation}
                className="w-full py-2.5 rounded-md bg-[#14e0c8] text-[#071316] font-bold text-xs hover:bg-[#2ef0d9] active:scale-[0.98] transition cursor-pointer"
              >
                Yeni Koşuyu Hesapla & Karşılaştır
              </button>
            </div>

            {/* Loaded Runs Comparison List (Barrera.ino "Pistas cargadas") */}
            <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300">
                  Yüklü Koşular / Karşılaştırma ({trackRuns.length})
                </h2>
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {trackRuns.map((run) => {
                  const isActive = activeRun?.id === run.id;
                  const isVis = Boolean(visibleRunIds[run.id]);
                  return (
                    <div
                      key={run.id}
                      onClick={() => {
                        setActiveRunId(run.id);
                        setFrameCursor(run.frames.length - 1);
                        setIsPlaying(false);
                      }}
                      className={`p-2.5 rounded-md border transition cursor-pointer ${
                        isActive
                          ? 'bg-[#161f2b] border-[#14e0c8]/60'
                          : 'bg-[#0b1017] border-[#1d2836] hover:border-[#2c3b4f]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: run.color }}
                          />
                          <span className="text-xs font-semibold text-white truncate">
                            {run.label}
                          </span>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setVisibleRunIds((prev) => ({ ...prev, [run.id]: !prev[run.id] }));
                          }}
                          className="text-slate-400 hover:text-white cursor-pointer"
                          title="Görünürlük"
                        >
                          {isVis ? <Eye size={14} /> : <EyeSlash size={14} />}
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-1 mt-2 text-[10.5px] font-mono tabular-nums text-slate-300">
                        <div>
                          Tur:{' '}
                          <span className={run.completedLap ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                            {run.completedLap && run.lapTimeMs
                              ? `${(run.lapTimeMs / 1000).toFixed(2)}s`
                              : `${(run.distanceMm / 1000).toFixed(1)}m`}
                          </span>
                        </div>
                        <div>Ort: {run.avgSpeedMs} m/s</div>
                        <div>Çizgi: %{run.onLinePct}</div>
                      </div>

                      {run.failsafeTriggered && (
                        <div className="text-[10px] text-red-400 mt-1 truncate">
                          Failsafe: {run.failsafeReason}
                        </div>
                      )}

                      <div className="flex gap-1.5 mt-2 pt-2 border-t border-[#1d2836]">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSendRunToTrace(run);
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded bg-[#0f151e] border border-[#263445] hover:border-[#14e0c8] text-[10.5px] text-slate-200 cursor-pointer"
                        >
                          <Pulse size={12} className="text-[#14e0c8]" />
                          <span>İz Analizörüne Aktar</span>
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSaveRunToLaps(run, activeTrack, batteryV);
                          }}
                          className="px-2 py-1 rounded bg-[#0f151e] border border-[#263445] hover:border-emerald-400 text-[10.5px] text-emerald-300 cursor-pointer"
                          title="Tur Günlüğüne Kaydet"
                        >
                          <FloppyDisk size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Active Track Critical Zones */}
            {activeTrack.zones && activeTrack.zones.length > 0 && (
              <div className="bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-2">
                <h2 className="text-xs font-mono uppercase tracking-wider text-slate-300">
                  {activeTrack.shortName} — Kritik Bölgeler
                </h2>
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {activeTrack.zones.map((z) => (
                    <div
                      key={z.id}
                      className="p-2 rounded bg-[#0b1017] border border-[#1d2836] text-[11px]"
                    >
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            z.severity === 'critical'
                              ? 'bg-red-400'
                              : z.severity === 'warning'
                                ? 'bg-amber-400'
                                : 'bg-[#14e0c8]'
                          }`}
                        />
                        <span>{z.name}</span>
                      </div>
                      <p className="text-slate-400 mt-0.5 leading-snug">{z.note}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================== MODE 2: EXTENSIBLE TRACK LIBRARY & STUDIO =================== */}
      {viewMode === 'studio' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left: Track Catalog */}
          <div className="xl:col-span-5 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Kayıtlı Pist Kütüphanesi</h2>
              <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#161f2b] border border-[#2a394b] hover:border-[#14e0c8] text-xs text-slate-200 cursor-pointer">
                <UploadSimple size={14} />
                <span>JSON İçe Aktar</span>
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImportTrackJson(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <p className="text-xs text-slate-400">
              Yeni yarışma pistleri (Robotex, MEB, İztech veya 2027 Fibonacci) eklendikçe buradan
              tek tıkla seçip simülatörde ve tur günlüğünde kullanabilirsiniz.
            </p>

            <div className="space-y-2">
              {tracks.map((tr) => {
                const isSelected = activeTrack?.id === tr.id;
                return (
                  <div
                    key={tr.id}
                    className={`p-3 rounded-lg border transition ${
                      isSelected
                        ? 'bg-[#14e0c8]/10 border-[#14e0c8]/60'
                        : 'bg-[#0b1017] border-[#1d2836] hover:border-[#2c3c50]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">{tr.name}</span>
                          {tr.isPrimary && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#14e0c8]/20 text-[#14e0c8]">
                              ANA PİST
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                          {tr.category} · {tr.season} · {(tr.lengthMm / 1000).toFixed(2)} m · {tr.polylines.length} segment
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">{tr.description}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 mt-2.5 pt-2 border-t border-[#1d2836]">
                      <button
                        onClick={() => {
                          onSelectTrack(tr.id);
                          setViewMode('sim');
                        }}
                        className="px-2.5 py-1 rounded bg-[#14e0c8] text-[#071316] text-xs font-semibold cursor-pointer"
                      >
                        Simülatörde Aç
                      </button>
                      <button
                        onClick={() => {
                          const blob = new Blob([JSON.stringify(tr, null, 2)], {
                            type: 'application/json',
                          });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${tr.id}.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#161f2b] border border-[#263445] text-xs text-slate-300 hover:text-white cursor-pointer"
                      >
                        <DownloadSimple size={13} />
                        <span>JSON</span>
                      </button>
                      {!tr.isPrimary && (
                        <button
                          onClick={() => onDeleteTrack(tr.id)}
                          className="ml-auto p-1 rounded text-red-400 hover:bg-red-500/15 cursor-pointer"
                          title="Pisti Sil"
                        >
                          <Trash size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Interactive Canvas Track Builder */}
          <div className="xl:col-span-7 bg-[#0f151e] border border-[#222e3d] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Yeni Pist Oluşturucu (İnteraktif Çizim)</h2>
                <p className="text-xs text-slate-400">
                  Tuvale tıklayarak 2.5 cm ızgaralı pist çizgisi oluşturun. Kesikli çizgi veya kesişim için &ldquo;Yeni Segment&rdquo; ekleyin.
                </p>
              </div>
              <button
                onClick={handleSaveNewTrack}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#14e0c8] text-[#071316] text-xs font-bold hover:bg-[#2ef0d9] cursor-pointer"
              >
                <FloppyDisk size={15} weight="bold" />
                <span>Pisti Kütüphaneye Kaydet</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">Pist Adı</label>
                <input
                  type="text"
                  value={editorName}
                  onChange={(e) => setEditorName(e.target.value)}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">En (cm)</label>
                <input
                  type="number"
                  value={editorWidthCm}
                  onChange={(e) => setEditorWidthCm(Math.max(100, Number(e.target.value)))}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Boy (cm)</label>
                <input
                  type="number"
                  value={editorHeightCm}
                  onChange={(e) => setEditorHeightCm(Math.max(100, Number(e.target.value)))}
                  className="w-full bg-[#090d12] border border-[#263445] rounded px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                onClick={() => setEditorClickMode('point')}
                className={`px-2.5 py-1 rounded border cursor-pointer ${
                  editorClickMode === 'point'
                    ? 'bg-[#14e0c8]/15 border-[#14e0c8] text-[#14e0c8]'
                    : 'bg-[#161f2b] border-[#263445] text-slate-300'
                }`}
              >
                Nokta Ekle
              </button>
              <button
                onClick={() => setEditorClickMode('start')}
                className={`px-2.5 py-1 rounded border cursor-pointer ${
                  editorClickMode === 'start'
                    ? 'bg-emerald-500/15 border-emerald-400 text-emerald-300'
                    : 'bg-[#161f2b] border-[#263445] text-slate-300'
                }`}
              >
                Başlangıç Noktası Seç
              </button>
              <button
                onClick={() =>
                  setEditorStart((prev) => ({
                    ...prev,
                    headingDeg: (prev.headingDeg + 45) % 360,
                  }))
                }
                className="px-2.5 py-1 rounded bg-[#161f2b] border border-[#263445] text-slate-300 cursor-pointer"
              >
                Yön Döndür ({editorStart.headingDeg}°)
              </button>
              <button
                onClick={() => setEditorPolylines((prev) => [...prev, []])}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#161f2b] border border-[#263445] text-slate-300 hover:text-white cursor-pointer"
              >
                <Plus size={13} />
                <span>Yeni Segment (Kesik)</span>
              </button>
              <button
                onClick={() =>
                  setEditorPolylines((prev) => {
                    if (prev.length === 0) return [];
                    const copy = prev.map((pl) => [...pl]);
                    const last = copy[copy.length - 1];
                    if (last.length > 0) last.pop();
                    else copy.pop();
                    return copy;
                  })
                }
                className="px-2.5 py-1 rounded bg-[#161f2b] border border-[#263445] text-slate-300 cursor-pointer"
              >
                Geri Al
              </button>
              <button
                onClick={() => setEditorPolylines([[]])}
                className="px-2.5 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-300 cursor-pointer"
              >
                Temizle
              </button>
              <select
                value={editorCategory}
                onChange={(e) => setEditorCategory(e.target.value)}
                className="ml-auto bg-[#090d12] border border-[#263445] rounded px-2 py-1 text-xs text-slate-200"
              >
                <option value="Özel">Özel</option>
                <option value="Fibonacci">Fibonacci</option>
                <option value="Robotex">Robotex</option>
                <option value="MEB">MEB Robot</option>
              </select>
            </div>

            <canvas
              ref={studioCanvasRef}
              onClick={handleStudioCanvasClick}
              className="w-full h-[420px] rounded border border-[#1d2836] cursor-crosshair block"
            />
          </div>
        </div>
      )}
    </div>
  );
}
