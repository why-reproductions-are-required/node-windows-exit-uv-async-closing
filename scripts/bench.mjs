// Time oxc-node's loader with two builds on one machine. Each round runs every build
// once, one process at a time, in reversed order every other round. A run that aborts
// at exit with the UV_HANDLE_CLOSING assertion is counted and left out of the times.
//
// Usage: node scripts/bench.mjs <entry> <dir>... [--rounds N]
// Example: node scripts/bench.mjs ./src/many.ts oxc-node-core-before oxc-node-core-after
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { rounds: { type: 'string', default: '200' } },
});
const [entry, ...dirs] = positionals;
const rounds = Number(values.rounds);
const env = { ...process.env, OXC_TSCONFIG_PATH: 'configs with spaces/compat.json' };
delete env.NODE_OPTIONS;
const times = Object.fromEntries(dirs.map((dir) => [dir, []]));
const aborts = Object.fromEntries(dirs.map((dir) => [dir, 0]));

function run(dir) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [`--import=./${dir}/register.mjs`, entry], {
    env,
    encoding: 'utf8',
  });
  const ms = performance.now() - started;
  if (result.status === 0xc0000409 || result.stderr.includes('UV_HANDLE_CLOSING')) {
    aborts[dir]++;
    return null;
  }
  if (result.status !== 0) {
    throw new Error(`${dir} exited with ${result.status}\n${result.stderr}`);
  }
  return ms;
}

for (let i = 0; i < 5; i++) dirs.forEach(run);
dirs.forEach((dir) => (aborts[dir] = 0));
for (let i = 0; i < rounds; i++) {
  for (const dir of i % 2 ? [...dirs].reverse() : dirs) {
    times[dir].push(run(dir));
  }
}

const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)];
const rows = dirs.map((dir) => {
  const xs = times[dir].filter((ms) => ms !== null);
  const paired = times[dir]
    .map((ms, i) => (ms === null || times[dirs[0]][i] === null ? null : ms - times[dirs[0]][i]))
    .filter((ms) => ms !== null);
  return `| ${process.version} | ${entry} | ${dir} | ${rounds} | ${aborts[dir]} | ${quantile(xs, 0.5).toFixed(1)} | ${quantile(xs, 0.25).toFixed(1)} | ${quantile(xs, 0.75).toFixed(1)} | ${quantile(paired, 0.5).toFixed(2)} |`;
});
const table = [
  `| Node.js | Entry | Build | Rounds | Aborts | Median ms | p25 ms | p75 ms | Paired median vs ${dirs[0]}, ms |`,
  '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...rows,
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n`);
}
