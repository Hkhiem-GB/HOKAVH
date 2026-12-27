import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { extname, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export const app = { isPackaged: false, getPath: () => "", getAppPath: () => process.cwd() }; export default { app };',
      };
    }

    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !extname(specifier)) {
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();
      const basePath = resolvePath(parentPath, '..', specifier);
      const candidates = [`${basePath}.ts`, `${basePath}.tsx`, `${basePath}.js`, resolvePath(basePath, 'index.ts')];
      for (const candidate of candidates) {
        if (existsSync(candidate)) {
          return {
            shortCircuit: true,
            url: pathToFileURL(candidate).href,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
