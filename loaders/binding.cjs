// Load the vite-plus native binding (napi-rs, with Rolldown and oxc-node
// compiled in) and register no hooks.
const path = require('node:path');

const binding = require(path.join(__dirname, '..', 'node_modules', 'vite-plus', 'binding', 'index.cjs'));
if (typeof binding.oxcNode !== 'object') {
  throw new Error('the vite-plus binding did not load');
}
