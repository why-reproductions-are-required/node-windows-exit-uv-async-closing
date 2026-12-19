// Make COUNT external ArrayBuffers with the addon and drop them. With GC=minor,
// start a young-generation collection last. Then return, so the process exits
// while a V8 background thread may still free their backing stores.
const addon = require('../build/Release/addon.node');

const count = Number(process.env.COUNT ?? 20000);
for (let i = 0; i < count; i++) {
  addon.external(64);
}
if (process.env.GC === 'minor') {
  globalThis.gc({ type: 'minor' });
}
console.log(JSON.stringify({ count, gc: process.env.GC ?? null }));
