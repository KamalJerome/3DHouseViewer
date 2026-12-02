import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig(({ mode }) => ({
  base: './',
  publicDir: mode === 'standalone' ? false : 'public',
  plugins: mode === 'standalone' ? [viteSingleFile()] : [],
  build: { chunkSizeWarningLimit: 850, outDir: mode === 'standalone' ? 'standalone' : 'dist' },
}));
