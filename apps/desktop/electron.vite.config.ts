import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const repoEnvPath = resolve(root, '../../.env');
if (existsSync(repoEnvPath)) {
  loadDotenv({ path: repoEnvPath, override: false });
}

const bundledGoogleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '';
const bundledGoogleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: {
      'process.env.HOKAVH_BUNDLED_GOOGLE_CLIENT_ID': JSON.stringify(bundledGoogleClientId),
      'process.env.HOKAVH_BUNDLED_GOOGLE_CLIENT_SECRET': JSON.stringify(bundledGoogleClientSecret),
    },
    resolve: {
      alias: {
        '@hokavh/database': resolve(root, '../../packages/database/src/index.ts'),
      },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(root, 'electron/main.ts'),
        },
      },
    },
  },

  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(root, 'electron/preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },

  renderer: {
    root,
    resolve: {
      alias: {
        '@': resolve(root, 'src'),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(root, 'index.html'),
        },
      },
    },
  },
});
