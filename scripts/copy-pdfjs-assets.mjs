import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const srcBase = path.join(root, 'node_modules', 'pdfjs-dist');
const dstBase = path.join(root, 'public', 'pdfjs');

async function copyDir(sub) {
  const src = path.join(srcBase, sub);
  const dst = path.join(dstBase, sub);
  await fs.rm(dst, { recursive: true, force: true });
  await fs.mkdir(dst, { recursive: true });
  await fs.cp(src, dst, { recursive: true });
}

await copyDir('cmaps');
await copyDir('standard_fonts');
console.log('Copied pdfjs cmaps and standard_fonts to public/pdfjs');
