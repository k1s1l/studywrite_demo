// Сборка версии для GitHub Pages: всё работает в браузере. Результат — index.html, styles.css, app.js в корне.
import { build } from 'esbuild';
import fs from 'node:fs';

await build({
  entryPoints: ['web/main.ts'],
  bundle: true,
  format: 'iife',
  target: ['chrome100', 'safari16', 'firefox100'],
  minify: true,
  outfile: 'app.js',
  alias: { '@napi-rs/canvas': './web/canvas-shim.ts', 'node:fs': './web/fs-shim.ts' },
  inject: ['./web/buffer-shim.ts'],
  legalComments: 'none',
  logLevel: 'warning',
});
fs.copyFileSync('web/index.html', 'index.html');
fs.copyFileSync('site/styles.css', 'styles.css');
fs.writeFileSync('.nojekyll', '');
console.log('app.js', Math.round(fs.statSync('app.js').size / 1024), 'KB');
