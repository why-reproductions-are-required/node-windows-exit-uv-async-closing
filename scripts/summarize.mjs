// Merge the results/*.json files of every job into one Markdown table.
// Usage: node scripts/summarize.mjs <dir with result JSON files>
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? 'results';
const rows = [];
for (const file of fs.readdirSync(dir, { recursive: true })) {
  if (String(file).endsWith('.json')) {
    rows.push(JSON.parse(fs.readFileSync(path.join(dir, String(file)), 'utf8')));
  }
}
const version = (v) => v.slice(1).split('.').map(Number);
rows.sort((a, b) => {
  const [x, y] = [version(a.node), version(b.node)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.label ?? a.variant).localeCompare(b.label ?? b.variant) || a.procdump - b.procdump;
});

const lines = [
  '| Node.js | Variant | Dumps by | Runs | Aborts | Other failures | Seconds |',
  '| --- | --- | --- | ---: | ---: | ---: | ---: |',
  ...rows.map(
    (r) =>
      `| ${r.node} | ${r.label ?? r.variant} | ${r.procdump ? 'ProcDump' : 'WER'} | ${r.runs} | ${r.abort} | ${r.other} | ${r.seconds} |`,
  ),
];
console.log(lines.join('\n'));
