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

export interface CosyVoiceRefItem {
  id: string;
  audioFile: string;
  promptText: string;
}

const AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.m4a']);

function getCosyVoicesDir(): string {
  const install = resolveInstalled('cosyvoice');
  const dir = install?.serviceDir ?? path.join(process.cwd(), 'services', 'cosyvoice');
  return path.join(dir, 'voices');
}

function sanitizeVoiceId(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 48);
}

export async function listCosyVoiceRefs(): Promise<CosyVoiceRefItem[]> {
  const voicesDir = getCosyVoicesDir();
  if (!fs.existsSync(voicesDir)) return [];
  const entries = await fsp.readdir(voicesDir, { withFileTypes: true });
  const seen = new Set<string>();
  const items: CosyVoiceRefItem[] = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!AUDIO_EXTS.has(ext)) continue;
    const id = path.basename(entry.name, ext);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const txtPath = path.join(voicesDir, `${id}.txt`);
    let promptText = '';
    if (fs.existsSync(txtPath)) {
      promptText = (await fsp.readFile(txtPath, 'utf-8').catch(() => '')).trim();
    }
    items.push({ id, audioFile: entry.name, promptText });
  }
  return items;
}

export async function getLocalServiceStatus(
  id: LocalServiceId
): Promise<LocalServiceStatus> {
  const cfg = SERVICE_CONFIG[id];
  const install = resolveInstalled(id);
  const running = await probeHealth(cfg.port);
  let voices: Array<{ id: string; name: string }> = [];
  if (id === 'cosyvoice') {
    if (running) {
      voices = await fetchVoices(cfg.port);
    }
    if (voices.length === 0) {
      const diskRefs = await listCosyVoiceRefs().catch(() => []);
      voices = diskRefs.map((r) => ({
        id: r.id,
        name: `克隆音色：${r.id}${r.promptText ? '' : ' (缺参考文本)'}`,
      }));
    }
  }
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
  const safeName = sanitizeVoiceId(payload.name);
  const voiceId = safeName || path.basename(srcFile, ext);

  const voicesDir = getCosyVoicesDir();
  await fsp.mkdir(voicesDir, { recursive: true });
  await fsp.copyFile(srcFile, path.join(voicesDir, `${voiceId}${ext}`));
  await fsp.writeFile(
    path.join(voicesDir, `${voiceId}.txt`),
    payload.promptText.trim(),
    'utf-8'
  );
  return { ok: true, voiceId };
}

export async function updateCosyVoiceReference(payload: {
  voiceId: string;
  newName?: string;
  promptText: string;
}): Promise<{ ok: boolean; voiceId?: string; error?: string }> {
  const voicesDir = getCosyVoicesDir();
  if (!fs.existsSync(voicesDir)) return { ok: false, error: '音色目录不存在' };

  const entries = await fsp.readdir(voicesDir);
  const audioFile = entries.find((name) => {
    const ext = path.extname(name).toLowerCase();
    return AUDIO_EXTS.has(ext) && path.basename(name, ext) === payload.voiceId;
  });
  if (!audioFile) return { ok: false, error: `找不到音色「${payload.voiceId}」的音频文件` };

  const ext = path.extname(audioFile);
  const targetId = sanitizeVoiceId(payload.newName ?? payload.voiceId) || payload.voiceId;

  if (targetId !== payload.voiceId) {
    const targetAudio = path.join(voicesDir, `${targetId}${ext}`);
    if (fs.existsSync(targetAudio)) {
      return { ok: false, error: `音色名称「${targetId}」已存在` };
    }
    await fsp.rename(path.join(voicesDir, audioFile), targetAudio);
    const oldTxt = path.join(voicesDir, `${payload.voiceId}.txt`);
    if (fs.existsSync(oldTxt)) {
      await fsp.unlink(oldTxt).catch(() => {});
    }
  }

  await fsp.writeFile(
    path.join(voicesDir, `${targetId}.txt`),
    payload.promptText.trim(),
    'utf-8'
  );
  return { ok: true, voiceId: targetId };
}

export async function replaceCosyVoiceAudio(
  voiceId: string
): Promise<{ ok: boolean; audioFile?: string; error?: string }> {
  const win = BrowserWindow.getFocusedWindow();
  const picked = await dialog.showOpenDialog(win ?? undefined!, {
    title: `更换参考音频：${voiceId}`,
    properties: ['openFile'],
    filters: [{ name: '音频文件', extensions: ['wav', 'mp3', 'flac', 'm4a'] }],
  });
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false };
  }

  const voicesDir = getCosyVoicesDir();
  await fsp.mkdir(voicesDir, { recursive: true });
  const srcFile = picked.filePaths[0];
  const newExt = path.extname(srcFile).toLowerCase() || '.wav';
  const newFileName = `${voiceId}${newExt}`;

  const entries = await fsp.readdir(voicesDir);
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (AUDIO_EXTS.has(ext) && path.basename(name, ext) === voiceId) {
      await fsp.unlink(path.join(voicesDir, name)).catch(() => {});
    }
  }
  await fsp.copyFile(srcFile, path.join(voicesDir, newFileName));
  return { ok: true, audioFile: newFileName };
}

export async function deleteCosyVoiceReference(
  voiceId: string
): Promise<{ ok: boolean; error?: string }> {
  const voicesDir = getCosyVoicesDir();
  if (!fs.existsSync(voicesDir)) return { ok: true };
  const entries = await fsp.readdir(voicesDir);
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    if (
      (AUDIO_EXTS.has(ext) || ext === '.txt') &&
      path.basename(name, ext) === voiceId
    ) {
      await fsp.unlink(path.join(voicesDir, name)).catch(() => {});
    }
  }
  return { ok: true };
}
