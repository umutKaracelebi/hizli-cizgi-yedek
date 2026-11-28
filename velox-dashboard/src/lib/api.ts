import type {
  AtlasConfig,
  EepromLogDecoded,
  EepromMode,
  LapRecord,
  SavedLogInfo,
  TrackDefinition,
  UsbAspStatus,
} from '../../shared/types.ts';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const veloxApi = {
  getUsbAspStatus: () => apiJson<UsbAspStatus>('/api/usbasp/status'),
  probeUsbAsp: (programmer = 'usbasp', mcu = 'm328p', port?: string) =>
    apiJson<UsbAspStatus>('/api/usbasp/probe', {
      method: 'POST',
      body: JSON.stringify({ programmer, mcu, port: port || undefined }),
    }),
  readEepromUsbAsp: (programmer = 'usbasp', mcu = 'm328p', port?: string) =>
    apiJson<{ ok: boolean; decoded: EepromLogDecoded; rawOutput: string }>(
      '/api/usbasp/read-eeprom',
      {
        method: 'POST',
        body: JSON.stringify({ programmer, mcu, port: port || undefined }),
      }
    ),
  clearEepromUsbAsp: (programmer = 'usbasp', mcu = 'm328p', port?: string) =>
    apiJson<{ ok: boolean; rawOutput: string }>('/api/usbasp/clear-eeprom', {
      method: 'POST',
      body: JSON.stringify({ programmer, mcu, port: port || undefined }),
    }),
  compileFirmware: (payload: {
    sketch: 'ATLAS_Takim' | 'ATLAS_1.4.3_TraceMode';
    config: AtlasConfig;
    flash: boolean;
    programmer?: string;
  }) =>
    apiJson<{
      ok: boolean;
      flashBytes?: number;
      sramBytes?: number;
      hexPath?: string;
      sizeOutput?: string;
      flashOutput?: string;
      error?: string;
    }>('/api/firmware/compile', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listLogs: () => apiJson<{ logs: SavedLogInfo[] }>('/api/logs'),
  readLog: (filename: string) =>
    apiJson<{ ok: boolean; decoded: EepromLogDecoded }>(
      `/api/logs/${encodeURIComponent(filename)}`
    ),
  uploadLog: (filename: string, base64: string) =>
    apiJson<{ ok: boolean; decoded: EepromLogDecoded }>('/api/logs/upload', {
      method: 'POST',
      body: JSON.stringify({ filename, base64 }),
    }),
  generateSampleLog: (mode: EepromMode) =>
    apiJson<{ ok: boolean; decoded: EepromLogDecoded }>('/api/logs/sample', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  listTracks: () => apiJson<{ tracks: TrackDefinition[] }>('/api/tracks'),
  saveTrack: (track: TrackDefinition) =>
    apiJson<{ ok: boolean; track: TrackDefinition }>('/api/tracks', {
      method: 'POST',
      body: JSON.stringify(track),
    }),
  deleteTrack: (id: string) =>
    apiJson<{ ok: boolean }>(`/api/tracks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getConfig: () => apiJson<{ config: AtlasConfig }>('/api/config'),
  saveConfig: (config: AtlasConfig) =>
    apiJson<{ ok: boolean; config: AtlasConfig }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  listLaps: () => apiJson<{ laps: LapRecord[] }>('/api/laps'),
  addLap: (lap: Omit<LapRecord, 'id'>) =>
    apiJson<{ ok: boolean; lap: LapRecord }>('/api/laps', {
      method: 'POST',
      body: JSON.stringify(lap),
    }),
  deleteLap: (id: string) =>
    apiJson<{ ok: boolean }>(`/api/laps/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
