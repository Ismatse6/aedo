// Lo que la app de Android consulta para actualizarse: la versión, la huella del APK y las novedades de app/novedades.json.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const json = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const { version } = json('app/package.json');
const news = json('app/novedades.json');
if (news.version !== version) throw new Error(`app/novedades.json es de la ${news.version} y la app, de la ${version}`);
const apk = new URL('site/public/dl/aedo.apk', root);
const file = existsSync(apk) && readFileSync(apk);
const out = { version, ...(file && { size: file.length, sha256: createHash('sha256').update(file).digest('hex') }), news: { es: news.es, en: news.en } };
writeFileSync(new URL('site/public/dl/app.json', root), JSON.stringify(out) + '\n');
