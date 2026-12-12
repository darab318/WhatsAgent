import path from 'node:path';
import fs from 'node:fs';
import { build } from 'esbuild';

const root = process.cwd();
const entry = path.join(root, 'src', 'cli', 'mcp-stdio.ts');
const outfile = path.join(root, 'dist', 'cli', 'mcp-stdio.cjs');

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
});

const sizeKb = (fs.statSync(outfile).size / 1024).toFixed(1);
console.log(`[WhatsAgent] Bundled standalone MCP stdio bridge -> ${outfile} (${sizeKb} KB)`);
