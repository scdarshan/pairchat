import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// `base: './'` so the same build works at https://<user>.github.io/pairchat/ and at the site root.
// The build goes to docs/ because GitHub Pages serves it from main:/docs.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: { port: 5174 },
  build: { target: 'es2022', sourcemap: false, outDir: 'docs', emptyOutDir: true },
});
