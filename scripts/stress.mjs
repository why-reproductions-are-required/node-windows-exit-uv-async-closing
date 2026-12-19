// Run one variant many times in parallel and count the libuv
// `!(handle->flags & UV_HANDLE_CLOSING)` aborts.
//
// Usage: node scripts/stress.mjs <variant> [--runs N] [--concurrency N] [--procdump PATH]
//
// The children run on the same node.exe as this script (process.execPath).
// With --procdump, each child starts under Sysinternals ProcDump, which writes a
// full dump to $DUMP_DIR when the child dies of an unhandled exception.
// Results go to results/<variant>.json and, on GitHub Actions, to the step summary.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const COMPAT = 'configs with spaces/compat.json';

export const VARIANTS = {
  // The vite-plus CI step that hit the abort most often.
  'vite-plus-env': {
    args: ['--import=vite-plus/register', './src/config.ts'],
    env: { VP_SCRIPT_TSCONFIG: '', TSX_TSCONFIG_PATH: COMPAT },
  },
  'vite-plus': {
    args: ['--import=vite-plus/register', './src/config.ts'],
    env: { TSX_TSCONFIG_PATH: COMPAT },
  },
  // In-thread module.registerHooks() without a native addon.
  'js-hooks': {
    args: ['--import=./loaders/js-hooks.mjs', './src/config.ts'],
    env: {},
  },
  // The vite-plus native binding without hooks.
  binding: {
    args: ['--require=./loaders/binding.cjs', './src/plain.mjs'],
    env: {},
  },
  'binding-js-hooks': {
    args: ['--import=./loaders/binding-js-hooks.mjs', './src/config.ts'],
    env: {},
  },
  // No loader at all.
  'node-only': {
    args: ['./src/plain.mjs'],
    env: {},
  },
  // 300 TypeScript modules through the vite-plus loader (scripts/gen-modules.mjs).
  'vite-plus-many': {
    args: ['--import=vite-plus/register', './src/many.ts'],
    env: { TSX_TSCONFIG_PATH: COMPAT },
  },
  // The same, with a young-generation GC started just before the script returns.
  'vite-plus-many-gc': {
    args: ['--expose-gc', '--import=vite-plus/register', './src/many.ts'],
    env: { TSX_TSCONFIG_PATH: COMPAT, GC: 'minor' },
  },
  // oxc-node's own loader (`register.mjs`), built from source into ./oxc-node-core by
  // oxc-node.yml. It runs the same Rust load hook as the vite-plus loader.
  'oxc-node': {
    args: ['--import=./oxc-node-core/register.mjs', './src/config.ts'],
    env: { OXC_TSCONFIG_PATH: COMPAT },
  },
  'oxc-node-many': {
    args: ['--import=./oxc-node-core/register.mjs', './src/many.ts'],
    env: { OXC_TSCONFIG_PATH: COMPAT },
  },
  // External ArrayBuffers from a plain C Node-API addon; no vite-plus, no napi-rs.
  addon: {
    args: ['./src/addon-exit.cjs'],
    env: { COUNT: '20000' },
    runs: 1000,
  },
  'addon-100k': {
    args: ['./src/addon-exit.cjs'],
    env: { COUNT: '100000' },
    runs: 1000,
  },
  'addon-gc': {
    args: ['--expose-gc', './src/addon-exit.cjs'],
    env: { COUNT: '20000', GC: 'minor' },
    runs: 300,
  },
};

const STATUS_STACK_BUFFER_OVERRUN = 0xc0000409;
const ASSERTION = 'UV_HANDLE_CLOSING';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: '' },
    concurrency: { type: 'string', default: '' },
    procdump: { type: 'string', default: '' },
    // Names the result file and the summary row; defaults to the variant.
    label: { type: 'string', default: '' },
  },
});

const name = positionals[0];
const variant = VARIANTS[name];
if (!variant) {
  console.error(`usage: node scripts/stress.mjs <${Object.keys(VARIANTS).join('|')}>`);
  process.exit(2);
}
const runs = Number(values.runs || variant.runs || 1500);
const concurrency = Number(values.concurrency || os.availableParallelism() * 3);
const procdump = values.procdump;
// ProcDump writes a dump for every crash; keep the first few.
const MAX_DUMPS = 3;
const dumpCount = () =>
  fs.readdirSync(process.env.DUMP_DIR ?? '.').filter((f) => f.endsWith('.dmp')).length;

const baseEnv = { ...process.env };
for (const key of [
  'NODE_OPTIONS',
  'VP_SCRIPT_TSCONFIG',
  'TSX_TSCONFIG_PATH',
  'OXC_TSCONFIG_PATH',
  'TS_NODE_PROJECT',
]) {
  delete baseEnv[key];
}
const env = { ...baseEnv, ...variant.env };

function runOnce() {
  return new Promise((resolve) => {
    const started = performance.now();
    const [file, args] = procdump && dumpCount() < MAX_DUMPS
      ? [procdump, ['-accepteula', '-ma', '-e', '-x', process.env.DUMP_DIR, process.execPath, ...variant.args]]
      : [process.execPath, variant.args];
    const child = spawn(file, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('close', (code, signal) => {
      resolve({ code, signal, stdout, stderr, ms: performance.now() - started, pid: child.pid });
    });
  });
}

const counts = { ok: 0, abort: 0, other: 0 };
const exitCodes = {};
const samples = [];
let firstStdout = null;
let next = 0;
const started = Date.now();

async function worker() {
  while (next < runs) {
    const index = next++;
    const result = await runOnce();
    const key = result.signal ?? String(result.code);
    exitCodes[key] = (exitCodes[key] ?? 0) + 1;
    const aborted = result.code === STATUS_STACK_BUFFER_OVERRUN || result.stderr.includes(ASSERTION);
    if (aborted) {
      counts.abort++;
    } else if (result.code === 0) {
      counts.ok++;
      firstStdout ??= result.stdout;
    } else {
      counts.other++;
    }
    if ((aborted || result.code !== 0) && samples.length < 5) {
      samples.push({ index, pid: result.pid, code: result.code, signal: result.signal, stdout: result.stdout, stderr: result.stderr });
    }
    if (aborted) {
      console.log(`run ${index} (pid ${result.pid}): exit ${result.code}\n${result.stderr.trim()}`);
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, worker));

const label = (values.label || name) + (procdump ? '-procdump' : '');
const summary = {
  variant: name,
  label,
  node: process.version,
  args: variant.args,
  env: variant.env,
  runs,
  concurrency,
  procdump: Boolean(procdump),
  cpus: os.availableParallelism(),
  seconds: Math.round((Date.now() - started) / 1000),
  ...counts,
  exitCodes,
  firstStdout,
  samples,
};

fs.mkdirSync('results', { recursive: true });
fs.writeFileSync(path.join('results', `${label}.json`), JSON.stringify(summary, null, 2));

console.log(
  `${label} on ${process.version}: ${counts.abort} aborts, ${counts.other} other failures, ${counts.ok} ok in ${runs} runs (${summary.seconds} s)`,
);
console.log(`exit codes: ${JSON.stringify(exitCodes)}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `| ${process.version} | ${label} | ${runs} | ${counts.abort} | ${counts.other} |\n`,
  );
}
