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

export interface LocalInstallProgress {
  id: LocalServiceId;
  stage: 'prepare' | 'venv' | 'deps' | 'repo' | 'download' | 'start' | 'done' | 'error';
  percent: number;
  message: string;
  done: boolean;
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
const installCtrls = new Map<LocalServiceId, AbortController>();
const installing = new Set<LocalServiceId>();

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

function getManagedDir(id: LocalServiceId): string {
  return path.join(app.getPath('userData'), 'folio-services', SERVICE_CONFIG[id].folder);
}

function findBundledScript(id: LocalServiceId): string | null {
  const folder = SERVICE_CONFIG[id].folder;
  const candidates = [
    path.join(app.getAppPath(), 'services', folder, 'server.py'),
    path.join(process.cwd(), 'services', folder, 'server.py'),
    path.resolve(path.dirname(app.getPath('exe')), '..', '..', 'services', folder, 'server.py'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function findUvBinary(): string | null {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = [
    path.join(home, '.local', 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    path.join(home, '.cargo', 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    'uv',
  ];
  for (const c of candidates) {
    if (c === 'uv' || fs.existsSync(c)) return c;
  }
  return null;
}

function resolveInstalled(id: LocalServiceId): {
  serviceDir: string;
  pythonPath: string;
  scriptPath: string;
} | null {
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
  const voices =
    id === 'cosyvoice' && running ? await fetchVoices(cfg.port) : [];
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
  if (!install) {
    // Strictly opt-in: never launch if not installed
    return getLocalServiceStatus(id);
  }
  if (await probeHealth(cfg.port)) {
    return getLocalServiceStatus(id);
  }
  if (children.get(id) && !children.get(id)!.killed) {
    return getLocalServiceStatus(id);
  }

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

export function cancelLocalServiceInstall(id: LocalServiceId): void {
  const ctrl = installCtrls.get(id);
  if (ctrl) {
    ctrl.abort();
    installCtrls.delete(id);
  }
}

function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  onLine?: (line: string) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let errTail = '';
    const onAbort = () => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      reject(new Error('已取消安装'));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const feed = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString('utf-8').trim();
      if (!text) return;
      if (isErr) errTail = (errTail + '\n' + text).slice(-800);
      const last = text.split(/\r?\n/).pop() || text;
      onLine?.(last.slice(0, 90));
    };
    proc.stdout?.on('data', (c) => feed(c, false));
    proc.stderr?.on('data', (c) => feed(c, true));
    proc.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('exit', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`${cmd} 退出 (${code}): ${errTail}`));
    });
  });
}

export async function installFasterWhisper(
  modelSize: string,
  onProgress: (ev: LocalInstallProgress) => void
): Promise<LocalServiceStatus> {
  if (installing.has('stt')) return getLocalServiceStatus('stt');
  installing.add('stt');
  const ctrl = new AbortController();
  installCtrls.set('stt', ctrl);

  const targetDir = resolveInstalled('stt')?.serviceDir ?? getManagedDir('stt');
  const pyPath =
    process.platform === 'win32'
      ? path.join(targetDir, '.venv', 'Scripts', 'python.exe')
      : path.join(targetDir, '.venv', 'bin', 'python');

  try {
    onProgress({
      id: 'stt',
      stage: 'prepare',
      percent: 5,
      message: `正在准备目录：${targetDir}`,
      done: false,
    });
    await fsp.mkdir(path.join(targetDir, 'models'), { recursive: true });
    const srcScript = findBundledScript('stt');
    const dstScript = path.join(targetDir, 'server.py');
    if (srcScript && path.resolve(srcScript) !== path.resolve(dstScript)) {
      await fsp.writeFile(dstScript, await fsp.readFile(srcScript));
    }

    const uv = findUvBinary();
    if (!fs.existsSync(pyPath)) {
      onProgress({
        id: 'stt',
        stage: 'venv',
        percent: 15,
        message: '正在创建 Python 3.12 虚拟环境…',
        done: false,
      });
      if (uv) {
        await runCmd(uv, ['venv', '--python', '3.12', path.join(targetDir, '.venv')], targetDir, ctrl.signal);
      } else {
        await runCmd(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', path.join(targetDir, '.venv')], targetDir, ctrl.signal);
      }
    }

    onProgress({
      id: 'stt',
      stage: 'deps',
      percent: 32,
      message: '正在安装 faster-whisper、FastAPI 与 uvicorn…',
      done: false,
    });
    const pkgs = ['faster-whisper', 'fastapi', 'uvicorn', 'python-multipart'];
    if (uv) {
      await runCmd(uv, ['pip', 'install', '--python', pyPath, ...pkgs], targetDir, ctrl.signal, (line) =>
        onProgress({ id: 'stt', stage: 'deps', percent: 48, message: `安装依赖：${line}`, done: false })
      );
    } else {
      await runCmd(pyPath, ['-m', 'pip', 'install', '-U', ...pkgs], targetDir, ctrl.signal, (line) =>
        onProgress({ id: 'stt', stage: 'deps', percent: 48, message: `安装依赖：${line}`, done: false })
      );
    }

    onProgress({
      id: 'stt',
      stage: 'download',
      percent: 65,
      message: `正在预热下载 Whisper 模型（${modelSize || 'small'}）…`,
      done: false,
    });
    await runCmd(
      pyPath,
      [
        '-c',
        `from faster_whisper import WhisperModel; WhisperModel(${JSON.stringify(
          modelSize || 'small'
        )}, device='cpu', compute_type='int8', download_root=r'${path.join(targetDir, 'models')}')`,
      ],
      targetDir,
      ctrl.signal,
      (line) =>
        onProgress({ id: 'stt', stage: 'download', percent: 78, message: `下载模型：${line}`, done: false })
    );

    onProgress({ id: 'stt', stage: 'start', percent: 92, message: '正在启动本地 Faster-Whisper 服务…', done: false });
    const status = await startLocalServiceIfInstalled('stt', {
      WHISPER_MODEL: modelSize || 'small',
    });
    if (!status.running) throw new Error(status.error || '启动 Faster-Whisper 失败');

    onProgress({
      id: 'stt',
      stage: 'done',
      percent: 100,
      message: `Faster-Whisper（${modelSize || 'small'}）安装并启动成功！`,
      done: true,
    });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    onProgress({ id: 'stt', stage: 'error', percent: 0, message: `安装失败：${message}`, done: true, error: message });
    return getLocalServiceStatus('stt');
  } finally {
    installing.delete('stt');
    installCtrls.delete('stt');
  }
}

export async function installCosyVoice2(
  onProgress: (ev: LocalInstallProgress) => void
): Promise<LocalServiceStatus> {
  if (installing.has('cosyvoice')) return getLocalServiceStatus('cosyvoice');
  installing.add('cosyvoice');
  const ctrl = new AbortController();
  installCtrls.set('cosyvoice', ctrl);

  const targetDir = resolveInstalled('cosyvoice')?.serviceDir ?? getManagedDir('cosyvoice');
  const repoDir = path.join(targetDir, 'CosyVoice');
  const modelDir = path.join(targetDir, 'models', 'CosyVoice2-0.5B');
  const pyPath =
    process.platform === 'win32'
      ? path.join(targetDir, '.venv', 'Scripts', 'python.exe')
      : path.join(targetDir, '.venv', 'bin', 'python');

  try {
    onProgress({ id: 'cosyvoice', stage: 'prepare', percent: 4, message: `正在准备目录：${targetDir}`, done: false });
    await fsp.mkdir(path.join(targetDir, 'models'), { recursive: true });
    await fsp.mkdir(path.join(targetDir, 'voices'), { recursive: true });
    const srcScript = findBundledScript('cosyvoice');
    const dstScript = path.join(targetDir, 'server.py');
    if (srcScript && path.resolve(srcScript) !== path.resolve(dstScript)) {
      await fsp.writeFile(dstScript, await fsp.readFile(srcScript));
    }

    if (!fs.existsSync(repoDir)) {
      onProgress({ id: 'cosyvoice', stage: 'repo', percent: 12, message: '正在克隆 CosyVoice 官方仓库（含子模块）…', done: false });
      await runCmd(
        'git',
        ['clone', '--recursive', '--depth', '1', 'https://github.com/FunAudioLLM/CosyVoice.git', repoDir],
        targetDir,
        ctrl.signal,
        (line) => onProgress({ id: 'cosyvoice', stage: 'repo', percent: 18, message: `git: ${line}`, done: false })
      );
    }

    const uv = findUvBinary();
    if (!fs.existsSync(pyPath)) {
      onProgress({ id: 'cosyvoice', stage: 'venv', percent: 24, message: '正在创建 Python 3.10 虚拟环境…', done: false });
      if (uv) {
        await runCmd(uv, ['venv', '--python', '3.10', path.join(targetDir, '.venv')], targetDir, ctrl.signal);
      } else {
        await runCmd('py', ['-3.10', '-m', 'venv', path.join(targetDir, '.venv')], targetDir, ctrl.signal);
      }
    }

    onProgress({ id: 'cosyvoice', stage: 'deps', percent: 34, message: '正在安装 PyTorch (CUDA 12.8，适配 RTX 50 系列)…', done: false });
    const torchArgs = [
      'torch',
      'torchaudio',
      '--index-url',
      'https://download.pytorch.org/whl/cu128',
    ];
    if (uv) {
      await runCmd(uv, ['pip', 'install', '--python', pyPath, ...torchArgs], targetDir, ctrl.signal, (line) =>
        onProgress({ id: 'cosyvoice', stage: 'deps', percent: 45, message: `PyTorch: ${line}`, done: false })
      );
      await runCmd(
        uv,
        ['pip', 'install', '--python', pyPath, 'fastapi', 'uvicorn', 'soundfile', 'pydantic', 'modelscope', 'conformer', 'diffusers', 'hydra-core', 'HyperPyYAML', 'inflect', 'librosa', 'lightning', 'omegaconf', 'onnxruntime', 'pyworld', 'rich', 'wget', 'WeTextProcessing'],
        targetDir,
        ctrl.signal,
        (line) => onProgress({ id: 'cosyvoice', stage: 'deps', percent: 60, message: `依赖: ${line}`, done: false })
      );
    } else {
      await runCmd(pyPath, ['-m', 'pip', 'install', ...torchArgs], targetDir, ctrl.signal);
      await runCmd(pyPath, ['-m', 'pip', 'install', 'fastapi', 'uvicorn', 'soundfile', 'pydantic', 'modelscope'], targetDir, ctrl.signal);
    }

    if (!fs.existsSync(modelDir)) {
      onProgress({ id: 'cosyvoice', stage: 'download', percent: 72, message: '正在通过 ModelScope 下载 CosyVoice2-0.5B 权重…', done: false });
      await runCmd(
        pyPath,
        [
          '-c',
          `from modelscope import snapshot_download; snapshot_download('iic/CosyVoice2-0.5B', local_dir=r'${modelDir}')`,
        ],
        targetDir,
        ctrl.signal,
        (line) => onProgress({ id: 'cosyvoice', stage: 'download', percent: 84, message: `ModelScope: ${line}`, done: false })
      );
    }

    onProgress({ id: 'cosyvoice', stage: 'start', percent: 94, message: '正在启动本地 CosyVoice2 服务…', done: false });
    const status = await startLocalServiceIfInstalled('cosyvoice');
    if (!status.running) throw new Error(status.error || '启动 CosyVoice2 失败');

    onProgress({ id: 'cosyvoice', stage: 'done', percent: 100, message: 'CosyVoice2 安装并启动成功！请添加 5~15 秒参考音频即可克隆音色。', done: true });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    onProgress({ id: 'cosyvoice', stage: 'error', percent: 0, message: `安装失败：${message}`, done: true, error: message });
    return getLocalServiceStatus('cosyvoice');
  } finally {
    installing.delete('cosyvoice');
    installCtrls.delete('cosyvoice');
  }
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

  const dir = resolveInstalled('cosyvoice')?.serviceDir ?? getManagedDir('cosyvoice');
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
