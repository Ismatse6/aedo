import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Notice { name: string; version?: string; license: string; text: string }

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => readFileSync(join(...p), 'utf8').replace(/\r\n/g, '\n').trim();
interface Package { name: string; version: string; license?: string; dependencies?: Record<string, string> }

function folder(name: string, from: string): string {
  for (let d = from; ; d = dirname(d)) {
    const p = join(d, 'node_modules', name);
    if (existsSync(join(p, 'package.json'))) return p;
    if (d === dirname(d)) throw new Error(`${name} is not installed`);
  }
}

/** Every file a package has about its licence, also those of what it carries inside. */
function texts(dir: string, inside = ''): string[] {
  return readdirSync(join(dir, inside), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((f) => {
      const p = join(inside, f.name);
      if (f.isDirectory()) return f.name === 'node_modules' ? [] : texts(dir, p);
      if (!/^(?:licen[cs]e|copying|notice|copyrightnotice)(?:[-_.](?!.*\.[cm]?[jt]s$).*)?$/i.test(f.name)) return [];
      return [inside ? `${p.replaceAll('\\', '/')}\n\n${read(dir, p)}` : read(dir, p)];
    });
}

/** What the licences of others ask to be shown, and that of Aedo first. It fails if a package does not say its own. */
export function notices(): Notice[] {
  const found = new Map<string, Notice>();
  const visit = (dir: string) => {
    if (found.has(dir)) return;
    const pkg = JSON.parse(read(dir, 'package.json')) as Package;
    const own = texts(dir);
    // Some only have it at the end of their readme.
    const readme = own.length ? undefined : readdirSync(dir).find((f) => /^readme/i.test(f));
    const text = own.length ? own.join('\n\n---\n\n') : readme && /^#+ *licen[cs]e.*$([\s\S]+)/im.exec(read(dir, readme))?.[1].trim();
    if (!text || !pkg.license) throw new Error(`${pkg.name} does not say its licence: add it to app/notices.ts`);
    found.set(dir, { name: pkg.name, version: pkg.version, license: pkg.license, text });
    for (const d of Object.keys(pkg.dependencies ?? {})) visit(folder(d, dir));
  };
  const app = JSON.parse(read(here, 'package.json')) as Package;
  for (const d of Object.keys(app.dependencies!)) visit(folder(d, here));
  const others: Notice[] = [
    ...found.values(),
    { name: 'AndroidX, Kotlin, Guava, JSpecify', license: 'Apache-2.0', text: read(here, 'licenses/apache-2.0.txt') },
    { name: 'FFmpeg (libavcodec, libavutil)', version: 'n9.1-dev-2902-g60a2818f76d', license: 'LGPL-2.1-or-later', text: `${read(here, 'licenses/ffmpeg.txt')}\n\n---\n\n${read(folder('@mediabunny/aac-encoder', here), 'licenses/ffmpeg/COPYING.LGPLv2.1')}` },
    { name: 'qwentts.cpp, ggml', license: 'MIT', text: read(here, 'licenses/voz.txt') },
  ];
  return [
    { name: 'Aedo', version: app.version, license: app.license!, text: `${read(here, '../LICENSE-EXCEPTIONS.md')}\n\n---\n\n${read(here, '../LICENSE')}` },
    ...others.sort((a, b) => a.name.replace('@', '').localeCompare(b.name.replace('@', ''))),
  ];
}
