// A plain JavaScript loader with the same shape as the vite-plus loader on
// Node.js >= 22.22.3: in-thread module.registerHooks() with a resolve hook that
// maps a tsconfig path alias and a load hook that returns transformed source.
// It loads no native addon.
import { registerHooks, setSourceMapsSupport, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ALIAS = pathToFileURL(path.resolve('src/config-compat.ts')).href;

setSourceMapsSupport(true, { nodeModules: true, generatedCode: true });

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@value') {
      return { url: ALIAS, format: 'module', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const code = readFileSync(fileURLToPath(url), 'utf8');
      return {
        format: 'module',
        source: stripTypeScriptTypes(code, { mode: 'strip' }),
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
