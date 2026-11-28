import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeAtlasEeprom, generateSampleEepromBin } from '../shared/eepromDecoder.ts';
import type { AtlasConfig, EepromMode, TrackDefinition } from '../shared/types.ts';
import { VeloxStorage } from './storage.ts';
import {
  clearEepromViaUsbAsp,
  compileAtlasSketch,
  probeUsbAsp,
  readEepromViaUsbAsp,
  resolveToolchainPaths,
} from './usbasp.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(appRoot, '..');

const storage = new VeloxStorage(appRoot);
const app = express();
const PORT = Number(process.env.PORT || 4321);

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Health & toolchain summary
app.get('/api/health', (_req, res) => {
  const tc = resolveToolchainPaths();
  res.json({
    ok: true,
    service: 'velox-dashboard-api',
    version: '1.0.0',
    avrdudeFound: Boolean(tc.avrdudeExe),
    avrGccFound: Boolean(tc.avrGccDir),
    workspaceRoot,
  });
});

// USBasp status (quick toolchain check without invoking avrdude)
app.get('/api/usbasp/status', (_req, res) => {
  const tc = resolveToolchainPaths();
  res.json({
    avrdudeFound: Boolean(tc.avrdudeExe),
    avrdudePath: tc.avrdudeExe,
    avrdudeConfPath: tc.avrdudeConf,
    avrGccFound: Boolean(tc.avrGccDir),
    avrGccPath: tc.avrGccDir,
    connected: false,
    lastChecked: new Date().toISOString(),
  });
});

// USBasp active hardware probe (avrdude -c usbasp -p m328p)
app.post('/api/usbasp/probe', async (req, res) => {
  const { programmer = 'usbasp', mcu = 'm328p', port } = req.body ?? {};
  const status = await probeUsbAsp(programmer, mcu, port);
  res.json(status);
});

// Read 1024-byte ATmega328P EEPROM via USBasp and decode ATLS v1 binary
app.post('/api/usbasp/read-eeprom', async (req, res) => {
  const { programmer = 'usbasp', mcu = 'm328p', port } = req.body ?? {};
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
  const filename = `usbasp_eeprom_${stamp}.bin`;
  const outPath = path.join(storage.logsDir, filename);

  const result = await readEepromViaUsbAsp(outPath, programmer, mcu, port);
  if (!result.ok || !result.bytes) {
    res.status(400).json({ ok: false, error: result.error, rawOutput: result.rawOutput });
    return;
  }

  const decoded = decodeAtlasEeprom(result.bytes, filename, storage.getConfig().CAL_MIN_CONTRAST);
  res.json({ ok: true, decoded, rawOutput: result.rawOutput });
});

// Clear ATmega328P EEPROM (fill 0xFF) via USBasp
app.post('/api/usbasp/clear-eeprom', async (req, res) => {
  const { programmer = 'usbasp', mcu = 'm328p', port } = req.body ?? {};
  const result = await clearEepromViaUsbAsp(programmer, mcu, port);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

// Compile (and optionally flash via USBasp) patched ATLAS_Takim or TraceMode firmware
app.post('/api/firmware/compile', async (req, res) => {
  const {
    sketch = 'ATLAS_Takim',
    config,
    flash = false,
    programmer = 'usbasp',
  } = req.body as {
    sketch?: 'ATLAS_Takim' | 'ATLAS_1.4.3_TraceMode';
    config?: AtlasConfig;
    flash?: boolean;
    programmer?: string;
  };

  const activeConfig = config ?? storage.getConfig();
  const result = await compileAtlasSketch({
    workspaceRoot,
    sketch,
    config: activeConfig,
    flash,
    programmer,
  });

  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

// Logs CRUD & sample generator
app.get('/api/logs', (_req, res) => {
  res.json({ logs: storage.listLogs() });
});

app.get('/api/logs/:filename', (req, res) => {
  const decoded = storage.readLog(req.params.filename);
  if (!decoded) {
    res.status(404).json({ ok: false, error: 'Log dosyası bulunamadı.' });
    return;
  }
  res.json({ ok: true, decoded });
});

app.post('/api/logs/upload', (req, res) => {
  const { filename = 'uploaded_eeprom.bin', base64 } = req.body as {
    filename?: string;
    base64?: string;
  };
  if (!base64) {
    res.status(400).json({ ok: false, error: 'base64 verisi gerekli.' });
    return;
  }
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  const decoded = storage.saveLogBytes(filename, bytes);
  res.json({ ok: true, decoded });
});

app.post('/api/logs/sample', (req, res) => {
  const mode = Number(req.body?.mode ?? 3) as EepromMode;
  const bytes = generateSampleEepromBin(mode);
  const decoded = decodeAtlasEeprom(
    bytes,
    `sample_mode_${mode}.bin`,
    storage.getConfig().CAL_MIN_CONTRAST
  );
  res.json({ ok: true, decoded });
});

// Tracks CRUD (Extensible Track System)
app.get('/api/tracks', (_req, res) => {
  res.json({ tracks: storage.listTracks() });
});

app.post('/api/tracks', (req, res) => {
  const track = req.body as TrackDefinition;
  if (!track || !track.name || !Array.isArray(track.polylines)) {
    res.status(400).json({ ok: false, error: 'Geçersiz pist verisi (name ve polylines gerekli).' });
    return;
  }
  const saved = storage.saveTrack(track);
  res.json({ ok: true, track: saved });
});

app.delete('/api/tracks/:id', (req, res) => {
  const deleted = storage.deleteTrack(req.params.id);
  if (!deleted) {
    res.status(400).json({ ok: false, error: 'Ana Pist 1 silinemez veya pist bulunamadı.' });
    return;
  }
  res.json({ ok: true });
});

// ATLAS Config
app.get('/api/config', (_req, res) => {
  res.json({ config: storage.getConfig() });
});

app.put('/api/config', (req, res) => {
  const saved = storage.saveConfig(req.body as Partial<AtlasConfig>);
  res.json({ ok: true, config: saved });
});

// Lap Records
app.get('/api/laps', (_req, res) => {
  res.json({ laps: storage.listLaps() });
});

app.post('/api/laps', (req, res) => {
  const created = storage.addLap(req.body);
  res.json({ ok: true, lap: created });
});

app.delete('/api/laps/:id', (req, res) => {
  const ok = storage.deleteLap(req.params.id);
  res.json({ ok });
});

// Serve built production frontend if dist exists
const distDir = path.join(appRoot, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[VELOX API] http://127.0.0.1:${PORT} ready (workspace: ${workspaceRoot})`);
});
