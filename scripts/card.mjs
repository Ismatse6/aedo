// Las imágenes que salen al compartir la web: la portada, con la cuerda sonando.
// Hay que repetirlas si cambian el título o los narradores: ./scripts/site.sh --no-build && node scripts/card.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../app/package.json', import.meta.url))('@playwright/test');
const root = new URL('../site/public/', import.meta.url);
const TYPES = { css: 'text/css', js: 'text/javascript', html: 'text/html', svg: 'image/svg+xml', webp: 'image/webp', woff2: 'font/woff2', mp3: 'audio/mpeg' };
const LOOK = 'header a:not(.brand),.tip,.names small{display:none!important}.hero{min-height:630px!important}.say{align-self:start;padding:0!important}.say h1{font-size:122px!important}.say p{margin-top:20px!important}.cord{height:150px!important}';

const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
for (const [lang, path, voice] of [['en', '', 'orfeo'], ['es', 'es/', 'demodoco']]) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.route('http://web.test/**', (r) => {
    const file = new URL(r.request().url()).pathname.slice(1).replace(/(^|\/)$/, '$1index.html');
    try { return r.fulfill({ body: readFileSync(new URL(file, root)), contentType: TYPES[file.split('.').pop()] }); } catch { return r.fulfill({ status: 404 }); }
  });
  await page.goto(`http://web.test/${path}`);
  await page.addStyleTag({ content: LOOK });
  await page.waitForTimeout(700);
  // Se tira de la cuerda en el narrador que lee ese idioma y se espera a que vaya por mitad del verso.
  const cord = await page.locator('#cord').boundingBox();
  const name = await page.locator(`[data-voice="${voice}"]`).boundingBox();
  const x = name.x + name.width / 2;
  await page.mouse.move(x, cord.y + 74);
  await page.mouse.down();
  await page.mouse.move(x, cord.y + 110, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(3300);
  await page.screenshot({ path: new URL(`img/card-${lang}.png`, root).pathname });
}
await browser.close();
