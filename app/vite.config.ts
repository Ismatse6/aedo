import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { notices } from './notices';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** pdf.js needs its character maps and fonts next to the app, not from a CDN. */
function pdfAssets(): Plugin {
  const src = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
  return {
    name: 'aedo-pdf-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /\/pdfjs\/((?:cmaps|standard_fonts|wasm)\/[\w.-]+)$/.exec((req.url ?? '').split('?')[0]);
        if (!m || !existsSync(src + m[1])) return next();
        res.setHeader('Content-Type', m[1].endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
        res.end(readFileSync(src + m[1]));
      });
    },
    writeBundle(o) {
      for (const d of ['cmaps', 'standard_fonts', 'wasm']) cpSync(src + d, join(o.dir!, 'pdfjs', d), { recursive: true });
    },
  };
}

/** The licences of everything the app carries, for its own screen. They travel in every package: the website, the server and Android. */
function licences(): Plugin {
  return {
    name: 'aedo-licences',
    configureServer(server) {
      server.middlewares.use('/licenses.json', (_, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(notices()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'licenses.json', source: JSON.stringify(notices()) });
    },
  };
}

/** Writes the list of files the service worker keeps for offline use. */
function precache(): Plugin {
  let out = '';
  return {
    name: 'aedo-precache',
    enforce: 'post',
    configResolved(c) {
      out = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const dir = out;
      if (!existsSync(join(dir, 'sw.js'))) return;
      const files: string[] = [];
      const walk = (d: string) => {
        for (const f of readdirSync(d)) {
          const p = join(d, f);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(dir, p).replaceAll('\\', '/'));
        }
      };
      walk(dir);
      const keep = files.filter((f) => !/^(?:sw\.js|index\.html|pdfjs\/|assets\/m4b-)|\.map$|cyrillic|vietnamese/.test(f)).sort();
      const h = createHash('sha256');
      for (const f of [...keep, 'index.html']) h.update(f).update(readFileSync(join(dir, f)));
      const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
      writeFileSync(join(dir, 'sw.js'), sw.replace('__VERSION__', h.digest('hex').slice(0, 12)).replace("['__FILES__']", JSON.stringify(['./', ...keep])));
    },
  };
}

/**
 * What the page may run: only its own files. A document with a program inside could not start it, nor reach the key of the server.
 * It says it itself, and not whoever serves it, because the same page comes from the website, from each server and from the Android app.
 */
function onlyOurs(): Plugin {
  return {
    name: 'aedo-only-ours',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const own = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
        const rules = [
          "default-src 'self'",
          `script-src 'self' 'wasm-unsafe-eval' ${own.join(' ')}`,
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: http: https:",
          "font-src 'self' data: blob:",
          "media-src 'self' data: blob:",
          // Each person's server is at a different address.
          'connect-src * data: blob:',
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ];
        return html.replace('<meta charset="utf-8" />', `$&\n    <meta http-equiv="Content-Security-Policy" content="${rules.join('; ')}" />`);
      },
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), pdfAssets(), licences(), onlyOurs(), precache()],
  define: { __APP_VERSION__: JSON.stringify(process.env.AEDO_VERSION ?? pkg.version) },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  server: { host: true, port: 5273 },
  preview: { port: 5274 },
});
