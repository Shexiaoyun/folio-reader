import { spawn } from 'node:child_process';
import net from 'node:net';

const PORT = 5173;
const URL = `http://127.0.0.1:${PORT}`;
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function waitForPort(port, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for port ${port}`));
        } else {
          setTimeout(check, 250);
        }
      });
    };
    check();
  });
}

function run(cmd, args, env = {}) {
  return spawn(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
}

async function main() {
  const assets = run(process.execPath, ['scripts/copy-pdfjs-assets.mjs']);
  await new Promise((resolve, reject) => {
    assets.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Copy pdfjs assets failed (${code})`))
    );
  });

  const tscBuild = run(npmCmd, ['run', 'build:main']);
  await new Promise((resolve, reject) => {
    tscBuild.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Main build failed (${code})`))
    );
  });

  const vite = run(npxCmd, ['vite', '--port', String(PORT), '--host', '127.0.0.1']);
  await waitForPort(PORT);

  const electron = run(npxCmd, ['electron', '.'], {
    VITE_DEV_SERVER_URL: URL,
  });

  const cleanup = () => {
    if (!vite.killed) vite.kill();
    if (!electron.killed) electron.kill();
    process.exit(0);
  };

  electron.on('exit', cleanup);
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
