import fs from 'node:fs';
import fsp from 'node:fs/promises';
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

export interface KokoroInstallProgress {
  stage: 'prepare' | 'venv' | 'deps' | 'download' | 'start' | 'done' | 'error';
  percent: number;
  message: string;
  done: boolean;
  error?: string;
}

export type KokoroMirror = 'hf-mirror' | 'huggingface';

const DEFAULT_PORT = 8880;
const DEFAULT_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

const MODEL_FILES = [
  {
    name: 'kokoro-v1.1-zh-int8.onnx',
    repoPath: 'xun/kokoro-v1.1-zh-onnx/resolve/main/onnx/kokoro-v1.1-zh-int8.onnx',
    approxBytes: 114299010,
  },
  {
    name: 'voices-v1.1-zh.bin',
    repoPath: 'xun/kokoro-v1.1-zh-onnx/resolve/main/onnx/voices-v1.1-zh.bin',
    approxBytes: 53815880,
  },
  {
    name: 'config.json',
    repoPath: 'xun/kokoro-v1.1-zh-onnx/resolve/main/onnx/config.json',
    approxBytes: 2500,
  },
];

let childProc: ChildProcess | null = null;
let lastError: string | undefined;
let installAbortCtrl: AbortController | null = null;
let installInProgress = false;

function getCandidateDirs(): string[] {
  const dirs = new Set<string>();
  const appPath = app.getAppPath();
  const exeDir = path.dirname(app.getPath('exe'));

  dirs.add(path.join(process.cwd(), 'services', 'kokoro'));
  dirs.add(path.join(appPath, 'services', 'kokoro'));
  dirs.add(path.resolve(exeDir, '..', '..', 'services', 'kokoro'));
  dirs.add(path.join(exeDir, 'services', 'kokoro'));
  dirs.add(path.join(app.getPath('userData'), 'folio-services', 'kokoro'));
  return Array.from(dirs);
}

function getManagedInstallDir(): string {
  return path.join(app.getPath('userData'), 'folio-services', 'kokoro');
}

function findBundledServerScript(): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'services', 'kokoro', 'server.py'),
    path.join(process.cwd(), 'services', 'kokoro', 'server.py'),
    path.resolve(path.dirname(app.getPath('exe')), '..', '..', 'services', 'kokoro', 'server.py'),
    path.join(process.resourcesPath || '', 'services', 'kokoro', 'server.py'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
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

export function cancelKokoroInstall(): void {
  if (installAbortCtrl) {
    installAbortCtrl.abort();
    installAbortCtrl = null;
  }
}

function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  onOutput?: (line: string) => void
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

    const handleChunk = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString('utf-8').trim();
      if (!text) return;
      if (isErr) errTail = (errTail + '\n' + text).slice(-800);
      const lastLine = text.split(/\r?\n/).pop() || text;
      onOutput?.(lastLine.slice(0, 90));
    };

    proc.stdout?.on('data', (c) => handleChunk(c, false));
    proc.stderr?.on('data', (c) => handleChunk(c, true));

    proc.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    proc.on('exit', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`命令执行失败 (${cmd} exited ${code}): ${errTail}`));
    });
  });
}

async function downloadFileWithProgress(
  url: string,
  destPath: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void
): Promise<void> {
  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`下载失败 (${res.status}): ${url}`);
  }
  const totalHeader = Number(res.headers.get('content-length') || '0');
  const tmpPath = `${destPath}.part`;
  await fsp.mkdir(path.dirname(destPath), { recursive: true });

  const file = await fsp.open(tmpPath, 'w');
  let loaded = 0;
  try {
    const reader = res.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        await file.write(value);
        loaded += value.byteLength;
        onProgress(loaded, totalHeader);
      }
    }
  } catch (err) {
    await file.close();
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
  await file.close();
  await fsp.rename(tmpPath, destPath);
}

export async function installKokoro(
  mirror: KokoroMirror,
  onProgress: (ev: KokoroInstallProgress) => void
): Promise<KokoroStatus> {
  if (installInProgress) {
    return getKokoroStatus();
  }
  installInProgress = true;
  const ctrl = new AbortController();
  installAbortCtrl = ctrl;

  const targetDir = resolveInstalledKokoro()?.serviceDir ?? getManagedInstallDir();
  const modelsDir = path.join(targetDir, 'models');
  const pyPath =
    process.platform === 'win32'
      ? path.join(targetDir, '.venv', 'Scripts', 'python.exe')
      : path.join(targetDir, '.venv', 'bin', 'python');

  try {
    onProgress({
      stage: 'prepare',
      percent: 4,
      message: `正在准备安装目录：${targetDir}`,
      done: false,
    });
    await fsp.mkdir(modelsDir, { recursive: true });

    // Copy bundled server.py into target directory
    const serverSrc = findBundledServerScript();
    const serverDst = path.join(targetDir, 'server.py');
    if (serverSrc && path.resolve(serverSrc) !== path.resolve(serverDst)) {
      const content = await fsp.readFile(serverSrc);
      await fsp.writeFile(serverDst, content);
    }
    if (!fs.existsSync(serverDst)) {
      throw new Error('找不到内置的 Kokoro server.py 脚本');
    }

    // Create Python 3.12 virtualenv via uv (or fallback to python)
    if (!fs.existsSync(pyPath)) {
      onProgress({
        stage: 'venv',
        percent: 10,
        message: '正在创建 Python 3.12 虚拟环境…',
        done: false,
      });
      const uv = findUvBinary();
      if (uv) {
        await runCommand(
          uv,
          ['venv', '--python', '3.12', path.join(targetDir, '.venv')],
          targetDir,
          ctrl.signal,
          (line) =>
            onProgress({
              stage: 'venv',
              percent: 14,
              message: `创建环境：${line}`,
              done: false,
            })
        );
      } else {
        const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
        await runCommand(
          pyCmd,
          ['-m', 'venv', path.join(targetDir, '.venv')],
          targetDir,
          ctrl.signal,
          (line) =>
            onProgress({
              stage: 'venv',
              percent: 14,
              message: `创建环境：${line}`,
              done: false,
            })
        );
      }
    }

    // Install Python dependencies
    onProgress({
      stage: 'deps',
      percent: 20,
      message: '正在安装 kokoro-onnx、misaki[zh] 与 FastAPI 依赖…',
      done: false,
    });
    const packages = [
      'kokoro-onnx',
      'fastapi',
      'uvicorn',
      'soundfile',
      'pydantic',
      'misaki[zh]',
    ];
    const uv = findUvBinary();
    if (uv) {
      await runCommand(
        uv,
        ['pip', 'install', '--python', pyPath, ...packages],
        targetDir,
        ctrl.signal,
        (line) =>
          onProgress({
            stage: 'deps',
            percent: 28,
            message: `安装依赖：${line}`,
            done: false,
          })
      );
    } else {
      await runCommand(
        pyPath,
        ['-m', 'pip', 'install', '-U', ...packages],
        targetDir,
        ctrl.signal,
        (line) =>
          onProgress({
            stage: 'deps',
            percent: 28,
            message: `安装依赖：${line}`,
            done: false,
          })
      );
    }

    // Download model files (~160 MB total)
    const host =
      mirror === 'huggingface' ? 'https://huggingface.co' : 'https://hf-mirror.com';
    const totalExpected = MODEL_FILES.reduce((s, f) => s + f.approxBytes, 0);
    let completedBytes = 0;

    for (const mf of MODEL_FILES) {
      const dest = path.join(modelsDir, mf.name);
      if (fs.existsSync(dest) && fs.statSync(dest).size > Math.min(mf.approxBytes * 0.8, 1000)) {
        completedBytes += mf.approxBytes;
        continue;
      }

      const url = `${host}/${mf.repoPath}`;
      await downloadFileWithProgress(url, dest, ctrl.signal, (loaded, total) => {
        const currentTotal = total || mf.approxBytes;
        const overall = Math.min(
          1,
          (completedBytes + Math.min(loaded, currentTotal)) / totalExpected
        );
        const pct = Math.round(35 + overall * 58);
        const mb = (loaded / (1024 * 1024)).toFixed(1);
        const totalMb = (currentTotal / (1024 * 1024)).toFixed(1);
        onProgress({
          stage: 'download',
          percent: pct,
          message: `正在下载 ${mf.name}（${mb} / ${totalMb} MB）…`,
          done: false,
        });
      });
      completedBytes += mf.approxBytes;
    }

    // Warm up & start local server
    onProgress({
      stage: 'start',
      percent: 95,
      message: '下载完成，正在启动本地 Kokoro 服务…',
      done: false,
    });
    const status = await startKokoroIfInstalled();
    if (!status.running) {
      throw new Error(status.error || 'Kokoro 安装完成，但启动服务失败');
    }

    onProgress({
      stage: 'done',
      percent: 100,
      message: `安装并启动成功！已加载 ${status.voices.length} 个音色。`,
      done: true,
    });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    onProgress({
      stage: 'error',
      percent: 0,
      message: `安装失败：${message}`,
      done: true,
      error: message,
    });
    return getKokoroStatus();
  } finally {
    installInProgress = false;
    installAbortCtrl = null;
  }
}
