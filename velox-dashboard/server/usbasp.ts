import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AtlasConfig, UsbAspStatus } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

function findFirstFileRecursive(dir: string, targetName: string, maxDepth = 5): string | null {
  if (!dir || !fs.existsSync(dir) || maxDepth < 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  if (maxDepth > 0) {
    for (const e of entries) {
      if (e.isDirectory()) {
        const found = findFirstFileRecursive(path.join(dir, e.name), targetName, maxDepth - 1);
        if (found) return found;
      }
    }
  }
  return null;
}

export interface ToolchainPaths {
  avrdudeExe: string | null;
  avrdudeConf: string | null;
  avrGccDir: string | null;
  arduinoCoreRoot: string | null;
  ctagsExe: string | null;
}

export function resolveToolchainPaths(): ToolchainPaths {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const arduino15 = path.join(localAppData, 'Arduino15');

  const avrdudeRoot = path.join(arduino15, 'packages', 'arduino', 'tools', 'avrdude');
  const avrdudeExe = findFirstFileRecursive(avrdudeRoot, 'avrdude.exe', 4);
  let avrdudeConf: string | null = null;
  if (avrdudeExe) {
    const candidate = path.resolve(path.dirname(avrdudeExe), '..', 'etc', 'avrdude.conf');
    if (fs.existsSync(candidate)) avrdudeConf = candidate;
  }

  const gccRoot = path.join(arduino15, 'packages', 'arduino', 'tools', 'avr-gcc');
  const gppExe = findFirstFileRecursive(gccRoot, 'avr-g++.exe', 4);
  const avrGccDir = gppExe ? path.dirname(gppExe) : null;

  const avrHwRoot = path.join(arduino15, 'packages', 'arduino', 'hardware', 'avr');
  let arduinoCoreRoot: string | null = null;
  if (fs.existsSync(avrHwRoot)) {
    const versions = fs
      .readdirSync(avrHwRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    if (versions.length > 0) {
      arduinoCoreRoot = path.join(avrHwRoot, versions[0]);
    }
  }

  const ctagsRoot = path.join(arduino15, 'packages', 'builtin', 'tools', 'ctags');
  const ctagsExe = findFirstFileRecursive(ctagsRoot, 'ctags.exe', 4);

  return { avrdudeExe, avrdudeConf, avrGccDir, arduinoCoreRoot, ctagsExe };
}

function buildAvrdudeArgs(
  tc: ToolchainPaths,
  programmer = 'usbasp',
  mcu = 'm328p',
  port?: string
): string[] {
  const args: string[] = [];
  if (tc.avrdudeConf) args.push('-C', tc.avrdudeConf);
  args.push('-c', programmer, '-p', mcu);
  if (port) args.push('-P', port);
  return args;
}

function translateAvrdudeError(stderr: string): string {
  const lower = stderr.toLowerCase();
  if (lower.includes('could not find usb device') || lower.includes('cannot find usb')) {
    return 'USBasp cihazı bilgisayarda bulunamadı. USB bağlantısını ve Zadig (WinUSB) sürücüsünü kontrol edin.';
  }
  if (lower.includes('target does not answer') || lower.includes('program enable: target doesn')) {
    return 'USBasp algılandı ancak ATmega328P yanıt vermiyor. 6-pin ICSP kablo yönünü (kırmızı şerit = Pin 1) ve robot pilini kontrol edin.';
  }
  if (lower.includes('cannot set sck period')) {
    return 'USBasp SCK uyarısı (klon USBasp için normaldir, haberleşme devam edebilir).';
  }
  return stderr.trim().slice(0, 420) || 'avrdude bilinmeyen hata döndürdü.';
}

export async function probeUsbAsp(
  programmer = 'usbasp',
  mcu = 'm328p',
  port?: string
): Promise<UsbAspStatus> {
  const tc = resolveToolchainPaths();
  const base: UsbAspStatus = {
    avrdudeFound: Boolean(tc.avrdudeExe),
    avrdudePath: tc.avrdudeExe,
    avrdudeConfPath: tc.avrdudeConf,
    avrGccFound: Boolean(tc.avrGccDir),
    avrGccPath: tc.avrGccDir,
    connected: false,
    lastChecked: new Date().toISOString(),
  };

  if (!tc.avrdudeExe) {
    return { ...base, error: 'avrdude.exe bulunamadı (Arduino IDE AVR paketi kurulu değil).' };
  }

  const args = buildAvrdudeArgs(tc, programmer, mcu, port);
  try {
    const { stdout, stderr } = await execFileAsync(tc.avrdudeExe, args, {
      timeout: 9000,
      windowsHide: true,
    });
    const combined = `${stdout}\n${stderr}`;
    const sigMatch = combined.match(/Device signature\s*=\s*(0x[0-9a-fA-F]+)(?:\s*\(([^)]+)\))?/i);
    return {
      ...base,
      connected: true,
      mcuSignature: sigMatch?.[1] ?? '0x1e950f',
      mcuName: sigMatch?.[2] ?? 'ATmega328P',
      rawOutput: combined.trim(),
    };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    return {
      ...base,
      connected: false,
      rawOutput: combined.trim() || e.message,
      error: translateAvrdudeError(combined || e.message || ''),
    };
  }
}

export async function readEepromViaUsbAsp(
  outFilePath: string,
  programmer = 'usbasp',
  mcu = 'm328p',
  port?: string
): Promise<{ ok: boolean; bytes?: Uint8Array; rawOutput: string; error?: string }> {
  const tc = resolveToolchainPaths();
  if (!tc.avrdudeExe) {
    return { ok: false, rawOutput: '', error: 'avrdude.exe bulunamadı.' };
  }

  fs.mkdirSync(path.dirname(outFilePath), { recursive: true });
  const args = [
    ...buildAvrdudeArgs(tc, programmer, mcu, port),
    '-U',
    `eeprom:r:${outFilePath}:r`,
  ];

  try {
    const { stdout, stderr } = await execFileAsync(tc.avrdudeExe, args, {
      timeout: 15000,
      windowsHide: true,
    });
    const bytes = new Uint8Array(fs.readFileSync(outFilePath));
    return {
      ok: true,
      bytes,
      rawOutput: `${stdout}\n${stderr}`.trim(),
    };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    return {
      ok: false,
      rawOutput: combined.trim(),
      error: translateAvrdudeError(combined || e.message || ''),
    };
  }
}

export async function clearEepromViaUsbAsp(
  programmer = 'usbasp',
  mcu = 'm328p',
  port?: string
): Promise<{ ok: boolean; rawOutput: string; error?: string }> {
  const tc = resolveToolchainPaths();
  if (!tc.avrdudeExe) {
    return { ok: false, rawOutput: '', error: 'avrdude.exe bulunamadı.' };
  }

  const blankPath = path.join(os.tmpdir(), 'velox_eeprom_blank.bin');
  const buf = Buffer.alloc(1024, 0xff);
  fs.writeFileSync(blankPath, buf);

  const args = [
    ...buildAvrdudeArgs(tc, programmer, mcu, port),
    '-U',
    `eeprom:w:${blankPath}:r`,
  ];

  try {
    const { stdout, stderr } = await execFileAsync(tc.avrdudeExe, args, {
      timeout: 20000,
      windowsHide: true,
    });
    return { ok: true, rawOutput: `${stdout}\n${stderr}`.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    return {
      ok: false,
      rawOutput: combined.trim(),
      error: translateAvrdudeError(combined || e.message || ''),
    };
  }
}

function patchDefine(src: string, name: string, value: string): string {
  const regex = new RegExp(`(#define\\s+${name}\\s+)([^\\r\\n/]+)`, 'g');
  return src.replace(regex, `$1${value}`);
}

export async function compileAtlasSketch(options: {
  workspaceRoot: string;
  sketch: 'ATLAS_Takim' | 'ATLAS_1.4.3_TraceMode';
  config: AtlasConfig;
  flash?: boolean;
  programmer?: string;
}): Promise<{
  ok: boolean;
  flashBytes?: number;
  sramBytes?: number;
  hexPath?: string;
  sizeOutput?: string;
  flashOutput?: string;
  error?: string;
}> {
  const tc = resolveToolchainPaths();
  if (!tc.avrGccDir || !tc.arduinoCoreRoot || !tc.ctagsExe) {
    return {
      ok: false,
      error: 'avr-gcc, Arduino AVR çekirdeği veya ctags bulunamadı (%LOCALAPPDATA%\\Arduino15).',
    };
  }

  const srcDir =
    options.sketch === 'ATLAS_Takim'
      ? path.join(options.workspaceRoot, 'ATLAS_Takim')
      : path.join(options.workspaceRoot, 'ATLAS_1.4.3');
  const mainName = options.sketch === 'ATLAS_Takim' ? 'ATLAS_Takim.ino' : 'ATLAS_1.4.3.ino';

  if (!fs.existsSync(path.join(srcDir, mainName))) {
    return { ok: false, error: `Sketch bulunamadı: ${srcDir}` };
  }

  const buildDir = path.join(os.tmpdir(), `velox_build_${options.sketch}`);
  const copyDir = path.join(buildDir, 'sketch');
  const objDir = path.join(buildDir, 'obj');
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(copyDir, { recursive: true });
  fs.mkdirSync(objDir, { recursive: true });

  const inoFiles = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith('.ino'))
    .sort((a, b) => (a === mainName ? -1 : b === mainName ? 1 : a.localeCompare(b)));

  for (const f of inoFiles) {
    let content = fs.readFileSync(path.join(srcDir, f), 'utf8');
    if (f === mainName) {
      const c = options.config;
      content = patchDefine(content, 'MOTOR_L_SIGN', c.MOTOR_L_SIGN === 1 ? 'NOT_INVERTED' : 'INVERTED');
      content = patchDefine(content, 'MOTOR_R_SIGN', c.MOTOR_R_SIGN === 1 ? 'NOT_INVERTED' : 'INVERTED');
      content = patchDefine(content, 'KP', `${c.KP.toFixed(4)}f`);
      content = patchDefine(content, 'KD', `${c.KD.toFixed(4)}f`);
      content = patchDefine(content, 'BASE_VELOCITY_PWM', String(Math.round(c.BASE_VELOCITY_PWM)));
      content = patchDefine(content, 'MIN_VELOCITY_PWM', String(Math.round(c.MIN_VELOCITY_PWM)));
      content = patchDefine(content, 'MAX_VELOCITY_PWM', String(Math.round(c.MAX_VELOCITY_PWM)));
      content = patchDefine(content, 'VELOCITY_PWM_STEP', String(Math.round(c.VELOCITY_PWM_STEP)));
      content = patchDefine(content, 'IMPELLER_PWM', String(Math.round(c.IMPELLER_PWM)));
      content = patchDefine(content, 'RUN_VELOCITY_RAMP_TIME_MS', String(Math.round(c.RUN_VELOCITY_RAMP_TIME_MS)));
      content = patchDefine(content, 'RUN_IMPELLER_RAMP_TIME_MS', String(Math.round(c.RUN_IMPELLER_RAMP_TIME_MS)));
      content = patchDefine(content, 'CONTROL_LOOP_PERIOD_US', String(Math.round(c.CONTROL_LOOP_PERIOD_US)));
      content = patchDefine(content, 'STOP_BRAKE_TIME_MS', String(Math.round(c.STOP_BRAKE_TIME_MS)));
      content = patchDefine(content, 'CONTROL_MAX_PWM_FORWARD', String(Math.round(c.CONTROL_MAX_PWM_FORWARD)));
      content = patchDefine(content, 'CONTROL_MAX_PWM_BACKWARD', `(${Math.round(c.CONTROL_MAX_PWM_BACKWARD)})`);
      content = patchDefine(content, 'SENSORS_THRESHOLD_PCT', String(Math.round(c.SENSORS_THRESHOLD_PCT)));
      content = patchDefine(content, 'START_SIGNAL_CONFIRM_MS', String(Math.round(c.START_SIGNAL_CONFIRM_MS)));
      content = patchDefine(content, 'STOP_SIGNAL_CONFIRM_MS', String(Math.round(c.STOP_SIGNAL_CONFIRM_MS)));
      content = patchDefine(content, 'OFFLINE_DASH_CENTER_BAND', String(Math.round(c.OFFLINE_DASH_CENTER_BAND)));
      content = patchDefine(content, 'OFFLINE_DASH_STEER_MAX', String(Math.round(c.OFFLINE_DASH_STEER_MAX)));
      content = patchDefine(content, 'OFFLINE_GAP_BRIDGE_MS', String(Math.round(c.OFFLINE_GAP_BRIDGE_MS)));
      content = patchDefine(content, 'OFFLINE_DASH_COAST_MS', String(Math.round(c.OFFLINE_DASH_COAST_MS)));
      content = patchDefine(content, 'OFFLINE_DASH_REACQUIRE_BAND', String(Math.round(c.OFFLINE_DASH_REACQUIRE_BAND)));
      content = patchDefine(content, 'OFFLINE_MIN_CONFIRM_LOOPS', String(Math.round(c.OFFLINE_MIN_CONFIRM_LOOPS)));
      content = patchDefine(content, 'OFFLINE_DASH_SIDE_CONFIRM_MS', String(Math.round(c.OFFLINE_DASH_SIDE_CONFIRM_MS)));
      content = patchDefine(content, 'REACQUIRE_DAMP_MS', String(Math.round(c.REACQUIRE_DAMP_MS)));
      content = patchDefine(content, 'REACQUIRE_STEER_CLAMP', String(Math.round(c.REACQUIRE_STEER_CLAMP)));
      content = patchDefine(content, 'OFFLINE_SEARCH_PWM', String(Math.round(c.OFFLINE_SEARCH_PWM)));
      content = patchDefine(content, 'OFFLINE_SEARCH_FIRST_MS', String(Math.round(c.OFFLINE_SEARCH_FIRST_MS)));
      content = patchDefine(content, 'OFFLINE_SEARCH_MAX_MS', String(Math.round(c.OFFLINE_SEARCH_MAX_MS)));
      content = patchDefine(content, 'OFFLINE_SEARCH_TRACK_MS', String(Math.round(c.OFFLINE_SEARCH_TRACK_MS)));
      content = patchDefine(content, 'OFFLINE_FAILSAFE_MS', String(Math.round(c.OFFLINE_FAILSAFE_MS)));
      content = patchDefine(content, 'INTERSECTION_HOLD_TIME_MS', String(Math.round(c.INTERSECTION_HOLD_TIME_MS)));
      content = patchDefine(content, 'INTERSECTION_MAX_MS', String(Math.round(c.INTERSECTION_MAX_MS)));
      content = patchDefine(content, 'CAL_MIN_CONTRAST', String(Math.round(c.CAL_MIN_CONTRAST)));
      if (options.sketch === 'ATLAS_1.4.3_TraceMode') {
        content = patchDefine(content, 'DEBUG_MODE_USE_SERIAL', '0');
        content = patchDefine(content, 'DEBUG_MODE_ALWAYS_ON', '1');
      }
    }
    fs.writeFileSync(path.join(copyDir, f), content, 'utf8');
  }

  const copiedInos = inoFiles.map((f) => path.join(copyDir, f));

  // Generate function prototypes via ctags (matches Arduino IDE / build_check.ps1)
  const ctagsRes = await execFileAsync(
    tc.ctagsExe,
    ['-u', '--language-force=c++', '-f', '-', '--c++-kinds=pf', '--fields=+iaS', ...copiedInos],
    { timeout: 10000, windowsHide: true }
  );

  const protos = new Set<string>();
  for (const line of ctagsRes.stdout.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 4) continue;
    const match = parts[2].match(/^\/\^(.*)\$\/;"$/);
    if (!match) continue;
    const decl = match[1].replace(/\\/g, '').split('{')[0].trimEnd();
    if (decl.length > 0) protos.add(`${decl};`);
  }

  const sketchCpp = path.join(buildDir, 'sketch.ino.cpp');
  const combinedSource = [
    '#include <Arduino.h>',
    ...Array.from(protos),
    ...copiedInos.map((p) => fs.readFileSync(p, 'utf8')),
  ].join('\n');
  fs.writeFileSync(sketchCpp, combinedSource, 'utf8');

  const gpp = path.join(tc.avrGccDir, 'avr-g++.exe');
  const gcc = path.join(tc.avrGccDir, 'avr-gcc.exe');
  const objcopy = path.join(tc.avrGccDir, 'avr-objcopy.exe');
  const sizeExe = path.join(tc.avrGccDir, 'avr-size.exe');

  const coreDir = path.join(tc.arduinoCoreRoot, 'cores', 'arduino');
  const variantDir = path.join(tc.arduinoCoreRoot, 'variants', 'eightanaloginputs');
  const standardVariantDir = path.join(tc.arduinoCoreRoot, 'variants', 'standard');
  const activeVariantDir = fs.existsSync(variantDir) ? variantDir : standardVariantDir;

  const baseFlags = [
    '-c',
    '-g',
    '-Os',
    '-w',
    '-mmcu=atmega328p',
    '-ffunction-sections',
    '-fdata-sections',
    '-flto',
    '-DARDUINO=10819',
    '-DARDUINO_AVR_NANO',
    '-DARDUINO_ARCH_AVR',
    '-DF_CPU=16000000L',
    `-I${coreDir}`,
    `-I${activeVariantDir}`,
    `-I${copyDir}`,
  ];
  const cFlags = [...baseFlags, '-std=gnu11'];
  const cppFlags = [...baseFlags, '-std=gnu++11', '-fpermissive', '-fno-exceptions', '-fno-threadsafe-statics'];

  const objFiles: string[] = [];
  const compileFile = async (src: string, idx: number) => {
    const out = path.join(objDir, `obj_${idx}.o`);
    const isC = src.endsWith('.c') || src.endsWith('.S');
    await execFileAsync(isC ? gcc : gpp, [...(isC ? cFlags : cppFlags), '-o', out, src], {
      timeout: 20000,
      windowsHide: true,
    });
    objFiles.push(out);
  };

  try {
    const coreFiles = fs
      .readdirSync(coreDir)
      .filter((f) => /\.(c|cpp|S)$/.test(f))
      .map((f) => path.join(coreDir, f));
    const allSources = [sketchCpp, ...coreFiles];

    for (let i = 0; i < allSources.length; i++) {
      await compileFile(allSources[i], i);
    }

    const elf = path.join(buildDir, `${options.sketch}.elf`);
    const hex = path.join(buildDir, `${options.sketch}.hex`);

    await execFileAsync(
      gpp,
      ['-Os', '-mmcu=atmega328p', '-Wl,--gc-sections', '-flto', '-fuse-linker-plugin', '-o', elf, ...objFiles, '-lm'],
      { timeout: 25000, windowsHide: true }
    );

    await execFileAsync(objcopy, ['-O', 'ihex', '-R', '.eeprom', elf, hex], {
      timeout: 10000,
      windowsHide: true,
    });

    const sizeRes = await execFileAsync(sizeExe, ['--format=avr', '--mcu=atmega328p', elf], {
      timeout: 10000,
      windowsHide: true,
    });

    const progMatch = sizeRes.stdout.match(/Program:\s*(\d+)\s*bytes/i);
    const dataMatch = sizeRes.stdout.match(/Data:\s*(\d+)\s*bytes/i);
    const flashBytes = progMatch ? Number(progMatch[1]) : undefined;
    const sramBytes = dataMatch ? Number(dataMatch[1]) : undefined;

    if (options.flash) {
      if (!tc.avrdudeExe) {
        return {
          ok: false,
          flashBytes,
          sramBytes,
          hexPath: hex,
          sizeOutput: sizeRes.stdout.trim(),
          error: 'Derleme başarılı ancak avrdude.exe bulunamadığı için yükleme yapılamadı.',
        };
      }
      const avrArgs = [
        ...buildAvrdudeArgs(tc, options.programmer || 'usbasp', 'm328p'),
        '-U',
        `flash:w:${hex}:i`,
      ];
      try {
        const flashRes = await execFileAsync(tc.avrdudeExe, avrArgs, {
          timeout: 30000,
          windowsHide: true,
        });
        return {
          ok: true,
          flashBytes,
          sramBytes,
          hexPath: hex,
          sizeOutput: sizeRes.stdout.trim(),
          flashOutput: `${flashRes.stdout}\n${flashRes.stderr}`.trim(),
        };
      } catch (ferr: unknown) {
        const fe = ferr as { stdout?: string; stderr?: string; message?: string };
        const combined = `${fe.stdout ?? ''}\n${fe.stderr ?? ''}`;
        return {
          ok: false,
          flashBytes,
          sramBytes,
          hexPath: hex,
          sizeOutput: sizeRes.stdout.trim(),
          flashOutput: combined.trim(),
          error: translateAvrdudeError(combined || fe.message || ''),
        };
      }
    }

    return {
      ok: true,
      flashBytes,
      sramBytes,
      hexPath: hex,
      sizeOutput: sizeRes.stdout.trim(),
    };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      error: `${e.stderr ?? ''}\n${e.stdout ?? ''}\n${e.message ?? ''}`.trim().slice(0, 800),
    };
  }
}
