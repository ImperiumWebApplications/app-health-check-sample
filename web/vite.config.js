import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

const version = process.env.VERSION === 'before' ? 'before' : 'after';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export default {
  root: here('.'),
  plugins: [react()],
  resolve: { alias: { '@payments': here(`../${version}/payments.js`) } },
  build: { outDir: here(`../dist/${version}`), emptyOutDir: true },
};
