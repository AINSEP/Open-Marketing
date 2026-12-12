import { defineConfig } from 'vitest/config';

// Vite's default esbuild filter omits the CommonJS TypeScript preload.
export default defineConfig({ esbuild: { include: /\.([cm]?ts|[jt]sx)$/ } });
