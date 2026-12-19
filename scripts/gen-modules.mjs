// Write src/many/ with COUNT small TypeScript modules and src/many.ts, which
// imports all of them. Every module the vite-plus loader transforms becomes one
// external ArrayBuffer (oxc-node returns its source as a napi-rs Uint8Array).
import fs from 'node:fs';

const count = Number(process.argv[2] ?? 300);
fs.rmSync('src/many', { recursive: true, force: true });
fs.mkdirSync('src/many', { recursive: true });
const imports = [];
for (let i = 0; i < count; i++) {
  const name = `m${String(i).padStart(4, '0')}`;
  fs.writeFileSync(`src/many/${name}.ts`, `export const ${name}: number = ${i};\n`);
  imports.push(`import { ${name} } from './many/${name}.ts';`);
}
fs.writeFileSync(
  'src/many.ts',
  `${imports.join('\n')}
import { value } from '@value';
const sum: number = ${imports.map((_, i) => `m${String(i).padStart(4, '0')}`).join(' + ')};
if (process.env.GC === 'minor') {
  globalThis.gc!({ type: 'minor' });
}
console.log(JSON.stringify({ value, modules: ${count}, sum }));
`,
);
