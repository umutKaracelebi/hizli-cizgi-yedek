import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ATLAS_CONFIG } from '../shared/atlasSpecs.ts';
import { decodeAtlasEeprom, generateSampleEepromBin } from '../shared/eepromDecoder.ts';
import type {
  AtlasConfig,
  EepromLogDecoded,
  EepromMode,
  LapRecord,
  SavedLogInfo,
  TrackDefinition,
} from '../shared/types.ts';

export class VeloxStorage {
  readonly dataDir: string;
  readonly tracksDir: string;
  readonly logsDir: string;
  readonly lapsFile: string;
  readonly configFile: string;

  constructor(baseDir: string) {
    this.dataDir = path.join(baseDir, 'data');
    this.tracksDir = path.join(this.dataDir, 'tracks');
    this.logsDir = path.join(this.dataDir, 'logs');
    this.lapsFile = path.join(this.dataDir, 'laps.json');
    this.configFile = path.join(this.dataDir, 'config.json');

    fs.mkdirSync(this.tracksDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });
    this.seedDefaults();
  }

  private seedDefaults() {
    if (!fs.existsSync(this.configFile)) {
      fs.writeFileSync(this.configFile, JSON.stringify(DEFAULT_ATLAS_CONFIG, null, 2), 'utf8');
    }

    if (!fs.existsSync(this.lapsFile)) {
      const initialLaps: LapRecord[] = [
        {
          id: 'lap-seed-1',
          date: '2026-09-27T14:20:00.000Z',
          trackId: 'pist-1-fibonacci',
          trackName: 'Pist 1 — Fibonacci (200×280 cm)',
          lapTimeMs: 16840,
          firmware: 'ATLAS_Takim (27 Eyl)',
          velocityPwm: 80,
          impellerPwm: 180,
          kp: 0.05,
          kd: 0.35,
          batteryVoltage: 8.32,
          batteryType: '2S',
          status: 'CLEAN',
          notes: 'Kesikli çizgi düzeltmesi sonrası ilk temiz referans turu. Sağ üst 55.7 mm boşluk pürüzsüz geçildi.',
        },
        {
          id: 'lap-seed-2',
          date: '2026-09-27T14:42:00.000Z',
          trackId: 'pist-1-fibonacci',
          trackName: 'Pist 1 — Fibonacci (200×280 cm)',
          lapTimeMs: 13920,
          firmware: 'ATLAS_Takim (27 Eyl)',
          velocityPwm: 100,
          impellerPwm: 200,
          kp: 0.05,
          kd: 0.35,
          batteryVoltage: 8.26,
          batteryType: '2S',
          status: 'CLEAN',
          notes: 'Taban hız 100 PWM, türbin 200 PWM. İki loop kesişimi 50 ms hold ile hatasız geçildi.',
        },
        {
          id: 'lap-seed-3',
          date: '2026-09-27T15:08:00.000Z',
          trackId: 'pist-1-fibonacci',
          trackName: 'Pist 1 — Fibonacci (200×280 cm)',
          lapTimeMs: 11480,
          firmware: 'ATLAS_Takim (27 Eyl)',
          velocityPwm: 130,
          impellerPwm: 205,
          kp: 0.055,
          kd: 0.42,
          batteryVoltage: 8.21,
          batteryType: '2S',
          status: 'CLEAN',
          notes: 'Üst-orta 90° köşede hafif dışa açılma ama hızlı toparlama. KD=0.42 zigzag salınımını azalttı.',
        },
      ];
      fs.writeFileSync(this.lapsFile, JSON.stringify(initialLaps, null, 2), 'utf8');
    }

    // Seed sample EEPROM .bin files if logs folder is empty so user can test immediately
    const existingLogs = fs.readdirSync(this.logsDir).filter((f) => f.endsWith('.bin'));
    if (existingLogs.length === 0) {
      const samples: Array<{ name: string; mode: EepromMode }> = [
        { name: 'ornek_mode2_kalibrasyon.bin', mode: 2 },
        { name: 'ornek_mode1_kalibre_sensor.bin', mode: 1 },
        { name: 'ornek_mode3_pist1_konum_izi.bin', mode: 3 },
        { name: 'ornek_mode4_tribun_guc_izi.bin', mode: 4 },
      ];
      for (const s of samples) {
        const bytes = generateSampleEepromBin(s.mode);
        fs.writeFileSync(path.join(this.logsDir, s.name), bytes);
      }
    }
  }

  listTracks(): TrackDefinition[] {
    const files = fs.readdirSync(this.tracksDir).filter((f) => f.endsWith('.json'));
    const tracks: TrackDefinition[] = [];
    for (const f of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.tracksDir, f), 'utf8')) as TrackDefinition;
        tracks.push(parsed);
      } catch {
        // skip corrupted file
      }
    }
    tracks.sort((a, b) => {
      if (a.isPrimary && !b.isPrimary) return -1;
      if (!a.isPrimary && b.isPrimary) return 1;
      return a.name.localeCompare(b.name, 'tr');
    });
    return tracks;
  }

  saveTrack(track: TrackDefinition): TrackDefinition {
    const safeId = track.id.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || `track-${Date.now()}`;
    const clean: TrackDefinition = { ...track, id: safeId };
    fs.writeFileSync(
      path.join(this.tracksDir, `${safeId}.json`),
      JSON.stringify(clean, null, 2),
      'utf8'
    );
    return clean;
  }

  deleteTrack(id: string): boolean {
    if (id === 'pist-1-fibonacci') return false; // protect primary track
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    const target = path.join(this.tracksDir, `${safeId}.json`);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      return true;
    }
    return false;
  }

  getConfig(): AtlasConfig {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configFile, 'utf8')) as Partial<AtlasConfig>;
      return { ...DEFAULT_ATLAS_CONFIG, ...parsed };
    } catch {
      return { ...DEFAULT_ATLAS_CONFIG };
    }
  }

  saveConfig(cfg: Partial<AtlasConfig>): AtlasConfig {
    const merged: AtlasConfig = { ...this.getConfig(), ...cfg };
    fs.writeFileSync(this.configFile, JSON.stringify(merged, null, 2), 'utf8');
    return merged;
  }

  listLaps(): LapRecord[] {
    try {
      return JSON.parse(fs.readFileSync(this.lapsFile, 'utf8')) as LapRecord[];
    } catch {
      return [];
    }
  }

  addLap(lap: Omit<LapRecord, 'id'>): LapRecord {
    const laps = this.listLaps();
    const created: LapRecord = {
      ...lap,
      id: `lap-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    };
    laps.unshift(created);
    fs.writeFileSync(this.lapsFile, JSON.stringify(laps, null, 2), 'utf8');
    return created;
  }

  deleteLap(id: string): boolean {
    const laps = this.listLaps();
    const next = laps.filter((l) => l.id !== id);
    if (next.length === laps.length) return false;
    fs.writeFileSync(this.lapsFile, JSON.stringify(next, null, 2), 'utf8');
    return true;
  }

  listLogs(): SavedLogInfo[] {
    const files = fs
      .readdirSync(this.logsDir)
      .filter((f) => f.endsWith('.bin'))
      .map((filename) => {
        const full = path.join(this.logsDir, filename);
        const stat = fs.statSync(full);
        const bytes = new Uint8Array(fs.readFileSync(full));
        const decoded = decodeAtlasEeprom(bytes, filename);
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
          modeName: decoded.header.modeName,
          count: decoded.header.count,
          valid: decoded.header.valid,
        };
      });
    files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return files;
  }

  readLog(filename: string): EepromLogDecoded | null {
    const safe = path.basename(filename);
    const full = path.join(this.logsDir, safe);
    if (!fs.existsSync(full)) return null;
    const bytes = new Uint8Array(fs.readFileSync(full));
    return decodeAtlasEeprom(bytes, safe, this.getConfig().CAL_MIN_CONTRAST);
  }

  saveLogBytes(filename: string, bytes: Uint8Array): EepromLogDecoded {
    const safe = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
    const finalName = safe.endsWith('.bin') ? safe : `${safe}.bin`;
    const full = path.join(this.logsDir, finalName);
    fs.writeFileSync(full, bytes);
    return decodeAtlasEeprom(bytes, finalName, this.getConfig().CAL_MIN_CONTRAST);
  }
}
