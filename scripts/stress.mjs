// Run one variant many times in parallel and count the libuv
// `!(handle->flags & UV_HANDLE_CLOSING)` aborts.
//
// Usage: node scripts/stress.mjs <variant> [--runs N] [--concurrency N]
//
// The children run on the same node.exe as this script (process.execPath).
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
};

const STATUS_STACK_BUFFER_OVERRUN = 0xc0000409;
const ASSERTION = 'UV_HANDLE_CLOSING';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: '1000' },
    concurrency: { type: 'string', default: String(os.availableParallelism() * 3) },
  },
});

const name = positionals[0];
const variant = VARIANTS[name];
if (!variant) {
  console.error(`usage: node scripts/stress.mjs <${Object.keys(VARIANTS).join('|')}>`);
  process.exit(2);
}
const runs = Number(values.runs);
const concurrency = Number(values.concurrency);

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
    const child = spawn(process.execPath, variant.args, {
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

const summary = {
  variant: name,
  node: process.version,
  args: variant.args,
  env: variant.env,
  runs,
  concurrency,
  cpus: os.availableParallelism(),
  seconds: Math.round((Date.now() - started) / 1000),
  ...counts,
  exitCodes,
  firstStdout,
  samples,
};

fs.mkdirSync('results', { recursive: true });
fs.writeFileSync(path.join('results', `${name}.json`), JSON.stringify(summary, null, 2));

console.log(
  `${name} on ${process.version}: ${counts.abort} aborts, ${counts.other} other failures, ${counts.ok} ok in ${runs} runs (${summary.seconds} s)`,
);
console.log(`exit codes: ${JSON.stringify(exitCodes)}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `| ${process.version} | ${name} | ${runs} | ${counts.abort} | ${counts.other} |\n`,
  );
}
