import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';

export interface KokoroStatus {
  installed: boolean;
  running: boolean;
  managed: boolean;
  serviceDir: string | null;
  url: string;
  voices: Array<{ id: string; name: string }>;
  error?: string;
}

const DEFAULT_PORT = 8880;
const DEFAULT_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

let childProc: ChildProcess | null = null;
let lastError: string | undefined;

function getCandidateDirs(): string[] {
  const dirs = new Set<string>();
  const appPath = app.getAppPath();
  const exeDir = path.dirname(app.getPath('exe'));

  dirs.add(path.join(process.cwd(), 'services', 'kokoro'));
  dirs.add(path.join(appPath, 'services', 'kokoro'));
  // release/win-unpacked/Folio Reader.exe -> repo root/services/kokoro
  dirs.add(path.resolve(exeDir, '..', '..', 'services', 'kokoro'));
  dirs.add(path.join(exeDir, 'services', 'kokoro'));
  dirs.add(path.join(app.getPath('userData'), 'folio-services', 'kokoro'));
  return Array.from(dirs);
}

function resolveInstalledKokoro(): {
  serviceDir: string;
  pythonPath: string;
  scriptPath: string;
  modelPath: string;
  voicesPath: string;
} | null {
  const pyRel =
    process.platform === 'win32'
      ? path.join('.venv', 'Scripts', 'python.exe')
      : path.join('.venv', 'bin', 'python');

  for (const dir of getCandidateDirs()) {
    const pythonPath = path.join(dir, pyRel);
    const scriptPath = path.join(dir, 'server.py');
    const fullModel = path.join(dir, 'models', 'kokoro-v1.1-zh.onnx');
    const int8Model = path.join(dir, 'models', 'kokoro-v1.1-zh-int8.onnx');
    const modelPath = fs.existsSync(fullModel)
      ? fullModel
      : fs.existsSync(int8Model)
      ? int8Model
      : '';
    const voicesPath = path.join(dir, 'models', 'voices-v1.1-zh.bin');
    if (
      fs.existsSync(pythonPath) &&
      fs.existsSync(scriptPath) &&
      modelPath &&
      fs.existsSync(voicesPath)
    ) {
      return { serviceDir: dir, pythonPath, scriptPath, modelPath, voicesPath };
    }
  }
  return null;
}

async function probeHealth(baseUrl = DEFAULT_URL): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchKokoroVoices(
  baseUrl = DEFAULT_URL
): Promise<Array<{ id: string; name: string }>> {
  const cleaned = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(`${cleaned}/v1/audio/voices`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      voices?: Array<string | { id?: string; name?: string }>;
    };
    const list = Array.isArray(data.voices) ? data.voices : [];
    return list
      .map((item) =>
        typeof item === 'string'
          ? { id: item, name: item }
          : { id: String(item.id || ''), name: String(item.name || item.id || '') }
      )
      .filter((v) => v.id);
  } catch {
    clearTimeout(timer);
    return [];
  }
}

export async function getKokoroStatus(): Promise<KokoroStatus> {
  const install = resolveInstalledKokoro();
  const running = await probeHealth(DEFAULT_URL);
  const voices = running ? await fetchKokoroVoices(DEFAULT_URL) : [];
  return {
    installed: Boolean(install),
    running,
    managed: Boolean(childProc && !childProc.killed),
    serviceDir: install?.serviceDir ?? null,
    url: `${DEFAULT_URL}/v1`,
    voices,
    error: lastError,
  };
}

export async function startKokoroIfInstalled(): Promise<KokoroStatus> {
  lastError = undefined;
  const install = resolveInstalledKokoro();
  if (!install) {
    // Strictly never attempt to start when Kokoro is not installed
    return {
      installed: false,
      running: false,
      managed: false,
      serviceDir: null,
      url: `${DEFAULT_URL}/v1`,
      voices: [],
    };
  }

  if (await probeHealth(DEFAULT_URL)) {
    return getKokoroStatus();
  }

  if (childProc && !childProc.killed) {
    return getKokoroStatus();
  }

  try {
    const proc = spawn(install.pythonPath, [install.scriptPath], {
      cwd: install.serviceDir,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        KOKORO_HOST: '127.0.0.1',
        KOKORO_PORT: String(DEFAULT_PORT),
        KOKORO_MODEL: install.modelPath,
        KOKORO_VOICES: install.voicesPath,
        PYTHONUNBUFFERED: '1',
      },
    });
    childProc = proc;

    let stderrBuf = '';
    proc.stderr?.on('data', (chunk) => {
      stderrBuf += String(chunk);
      if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
    });
    proc.on('exit', (code) => {
      if (childProc === proc) {
        childProc = null;
      }
      if (code !== null && code !== 0) {
        lastError = `Kokoro 服务退出 (${code}): ${stderrBuf.trim().slice(-300)}`;
      }
    });

    // Wait up to 30s for server warmup
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (!childProc) break;
      if (await probeHealth(DEFAULT_URL)) {
        return getKokoroStatus();
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (!lastError && !(await probeHealth(DEFAULT_URL))) {
      lastError = stderrBuf.trim().slice(-300) || 'Kokoro 服务启动超时';
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    childProc = null;
  }

  return getKokoroStatus();
}

export function stopKokoro(): void {
  if (childProc) {
    try {
      childProc.kill();
    } catch {
      // ignore
    }
    childProc = null;
  }
}
