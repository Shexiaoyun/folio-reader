import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { app, dialog, BrowserWindow } from 'electron';

export type LocalServiceId = 'stt' | 'cosyvoice';

export interface LocalServiceStatus {
  id: LocalServiceId;
  installed: boolean;
  running: boolean;
  managed: boolean;
  serviceDir: string | null;
  url: string;
  voices: Array<{ id: string; name: string }>;
  error?: string;
}

const SERVICE_CONFIG: Record<
  LocalServiceId,
  { folder: string; port: number; envHost: string; envPort: string }
> = {
  stt: {
    folder: 'stt',
    port: 8000,
    envHost: 'WHISPER_HOST',
    envPort: 'WHISPER_PORT',
  },
  cosyvoice: {
    folder: 'cosyvoice',
    port: 9880,
    envHost: 'COSYVOICE_HOST',
    envPort: 'COSYVOICE_PORT',
  },
};

const children = new Map<LocalServiceId, ChildProcess>();
const lastErrors = new Map<LocalServiceId, string>();

function getCandidateDirs(id: LocalServiceId): string[] {
  const folder = SERVICE_CONFIG[id].folder;
  const appPath = app.getAppPath();
  const exeDir = path.dirname(app.getPath('exe'));
  return [
    path.join(process.cwd(), 'services', folder),
    path.join(appPath, 'services', folder),
    path.resolve(exeDir, '..', '..', 'services', folder),
    path.join(exeDir, 'services', folder),
    path.join(app.getPath('userData'), 'folio-services', folder),
  ];
}

function resolveInstalled(id: LocalServiceId) {
  const pyRel =
    process.platform === 'win32'
      ? path.join('.venv', 'Scripts', 'python.exe')
      : path.join('.venv', 'bin', 'python');

  for (const dir of getCandidateDirs(id)) {
    const pythonPath = path.join(dir, pyRel);
    const scriptPath = path.join(dir, 'server.py');
    if (!fs.existsSync(pythonPath) || !fs.existsSync(scriptPath)) continue;

    if (id === 'cosyvoice') {
      const modelDir = path.join(dir, 'models', 'CosyVoice2-0.5B');
      if (!fs.existsSync(modelDir)) continue;
    }
    return { serviceDir: dir, pythonPath, scriptPath };
  }
  return null;
}

async function probeHealth(port: number): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function fetchVoices(port: number): Promise<Array<{ id: string; name: string }>> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(`http://127.0.0.1:${port}/v1/audio/voices`, {
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      voices?: Array<{ id?: string; name?: string }>;
    };
    return (data.voices ?? [])
      .map((v) => ({ id: String(v.id || ''), name: String(v.name || v.id || '') }))
      .filter((v) => v.id);
  } catch {
    return [];
  }
}

export async function getLocalServiceStatus(
  id: LocalServiceId
): Promise<LocalServiceStatus> {
  const cfg = SERVICE_CONFIG[id];
  const install = resolveInstalled(id);
  const running = await probeHealth(cfg.port);
  const voices = id === 'cosyvoice' && running ? await fetchVoices(cfg.port) : [];
  return {
    id,
    installed: Boolean(install),
    running,
    managed: Boolean(children.get(id) && !children.get(id)!.killed),
    serviceDir: install?.serviceDir ?? null,
    url: `http://127.0.0.1:${cfg.port}/v1`,
    voices,
    error: lastErrors.get(id),
  };
}

export async function startLocalServiceIfInstalled(
  id: LocalServiceId,
  extraEnv: Record<string, string> = {}
): Promise<LocalServiceStatus> {
  lastErrors.delete(id);
  const cfg = SERVICE_CONFIG[id];
  const install = resolveInstalled(id);
  if (!install) return getLocalServiceStatus(id);
  if (await probeHealth(cfg.port)) return getLocalServiceStatus(id);
  if (children.get(id) && !children.get(id)!.killed) return getLocalServiceStatus(id);

  try {
    const proc = spawn(install.pythonPath, [install.scriptPath], {
      cwd: install.serviceDir,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        [cfg.envHost]: '127.0.0.1',
        [cfg.envPort]: String(cfg.port),
        PYTHONUNBUFFERED: '1',
        ...extraEnv,
      },
    });
    children.set(id, proc);

    let stderrBuf = '';
    proc.stderr?.on('data', (c) => {
      stderrBuf += String(c);
      if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
    });
    proc.on('exit', (code) => {
      if (children.get(id) === proc) children.delete(id);
      if (code !== null && code !== 0) {
        lastErrors.set(id, `服务退出 (${code}): ${stderrBuf.trim().slice(-280)}`);
      }
    });

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (!children.get(id)) break;
      if (await probeHealth(cfg.port)) return getLocalServiceStatus(id);
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!lastErrors.get(id) && !(await probeHealth(cfg.port))) {
      lastErrors.set(id, stderrBuf.trim().slice(-280) || '服务启动超时');
    }
  } catch (err) {
    lastErrors.set(id, err instanceof Error ? err.message : String(err));
    children.delete(id);
  }
  return getLocalServiceStatus(id);
}

export function stopLocalService(id: LocalServiceId): void {
  const proc = children.get(id);
  if (proc) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    children.delete(id);
  }
}

export function stopAllLocalServices(): void {
  stopLocalService('stt');
  stopLocalService('cosyvoice');
}

export async function addCosyVoiceReference(payload: {
  name: string;
  promptText: string;
}): Promise<{ ok: boolean; voiceId?: string; error?: string }> {
  const win = BrowserWindow.getFocusedWindow();
  const picked = await dialog.showOpenDialog(win ?? undefined!, {
    title: '选择参考音频（5~15 秒干净人声）',
    properties: ['openFile'],
    filters: [{ name: '音频文件', extensions: ['wav', 'mp3', 'flac', 'm4a'] }],
  });
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false };
  }

  const srcFile = picked.filePaths[0];
  const ext = path.extname(srcFile).toLowerCase() || '.wav';
  const safeName = payload.name
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 48);
  const voiceId = safeName || path.basename(srcFile, ext);

  const install = resolveInstalled('cosyvoice');
  const dir = install?.serviceDir ?? path.join(process.cwd(), 'services', 'cosyvoice');
  const voicesDir = path.join(dir, 'voices');
  await fsp.mkdir(voicesDir, { recursive: true });
  await fsp.copyFile(srcFile, path.join(voicesDir, `${voiceId}${ext}`));
  await fsp.writeFile(
    path.join(voicesDir, `${voiceId}.txt`),
    payload.promptText.trim(),
    'utf-8'
  );
  return { ok: true, voiceId };
}
