// Time oxc-node's loader with two builds on one machine. Each round runs every build
// once, one process at a time, in reversed order every other round.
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

function run(dir) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [`--import=./${dir}/register.mjs`, entry], {
    env,
    encoding: 'utf8',
  });
  const ms = performance.now() - started;
  if (result.status !== 0) {
    throw new Error(`${dir} exited with ${result.status}\n${result.stderr}`);
  }
  return ms;
}

for (let i = 0; i < 5; i++) dirs.forEach(run);
for (let i = 0; i < rounds; i++) {
  for (const dir of i % 2 ? [...dirs].reverse() : dirs) {
    times[dir].push(run(dir));
  }
}

const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)];
const rows = dirs.map((dir) => {
  const xs = times[dir];
  const paired = xs.map((ms, i) => ms - times[dirs[0]][i]);
  return `| ${process.version} | ${entry} | ${dir} | ${rounds} | ${quantile(xs, 0.5).toFixed(1)} | ${quantile(xs, 0.25).toFixed(1)} | ${quantile(xs, 0.75).toFixed(1)} | ${quantile(paired, 0.5).toFixed(2)} |`;
});
const table = [
  `| Node.js | Entry | Build | Rounds | Median ms | p25 ms | p75 ms | Paired median vs ${dirs[0]}, ms |`,
  '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ...rows,
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n`);
}
