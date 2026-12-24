import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Check the actual entry and referenced main chunk, not old chunks left in dist-electron.
const entry = 'dist-electron/main.js';
if (!existsSync(entry)) throw Error('Electron 번들이 없습니다. npm run build를 실행하세요.');
const contents = readFileSync(entry, 'utf8');
const chunk = contents.match(/import\s*["']\.\/(main-[\w-]+\.js)["']/)?.[1];
const main = chunk ? 'dist-electron/' + chunk : entry;
const bytes = readFileSync(main);
const built = statSync(main).mtimeMs;
const id = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
console.log(`Electron main: ${main} · ${id} · ${new Date(built).toISOString()}`);
const inputs = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', 'electron', 'vite.config.ts', 'package-lock.json'], { encoding: 'utf8' });
const newer = inputs.split('\0').filter(path => /\.(ts|json)$/.test(path) && !path.endsWith('.test.ts') && existsSync(path) && statSync(path).mtimeMs > built);
if (newer.length) {
  console.error('번들보다 최신인 입력 파일:', newer.join(', '));
  process.exitCode = 1;
}
if (process.exitCode) console.error('작업을 마친 뒤 npm run dev를 다시 시작하세요.');
