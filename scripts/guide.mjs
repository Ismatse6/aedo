// Convierte docs/servidor.md y docs/server.en.md en las páginas /es/guia/ y /guide/ de la web.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url);
const { marked } = await import(pathToFileURL(createRequire(new URL('app/', root)).resolve('marked')));
const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

let toc = [];
let copy = '';
const renderer = {
  heading({ tokens, depth }) {
    const text = this.parser.parseInline(tokens);
    const id = slug(text.replace(/<[^>]+>/g, ''));
    if (depth === 2) toc.push(`<li><a href="#${id}">${text}</a></li>`);
    return `<h${depth} id="${id}">${text}</h${depth}>\n`;
  },
  // GitHub deja las tildes en sus anclajes y aquí no van.
  link(token) {
    if (token.href[0] !== '#') return false;
    return `<a href="#${slug(token.href)}">${this.parser.parseInline(token.tokens)}</a>`;
  },
  code({ text }) {
    const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return `<div class="cmd"><pre tabindex="0"><code>${safe}</code></pre><button type="button" data-copy>${copy}</button></div>\n`;
  },
  table(token) {
    const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`).join('')}</tr>`;
    return `<div class="tablebox" tabindex="0"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>\n`;
  },
};
marked.use({ renderer });

const page = readFileSync(new URL('site/guia.html', root), 'utf8');
const EN = {
  'lang="es"': 'lang="en"',
  'Guía del servidor · Aedo': 'Server guide · Aedo',
  'Cómo instalar el servidor de voz de Aedo en Linux, Windows o Mac, enlazar el móvil y escuchar fuera de casa.':
    'How to install the Aedo voice server on Linux, Windows or Mac, link your phone and listen away from home.',
  'class="brand" href="/es/"': 'class="brand" href="/"',
  '<a href="/guide/" lang="en" hreflang="en">English</a>': '<a href="/es/guia/" lang="es" hreflang="es">Español</a>',
  '>Abrir Aedo<': '>Open Aedo<',
  'aria-label="Contenido"': 'aria-label="Contents"',
};

function write(source, folder, button, words = {}) {
  toc = [];
  copy = button;
  // A number never leaves its unit on the next line.
  const body = marked.parse(readFileSync(new URL(source, root), 'utf8')).replace(/(\d) ([GM]B)\b/g, '$1&nbsp;$2');
  // On a phone the page starts with its title, and the contents go below.
  const [title] = /<h1[\s\S]*?<\/h1>/.exec(body);
  let html = page;
  for (const [es, en] of Object.entries(words)) {
    if (!html.includes(es)) throw new Error(`guia.html ya no contiene: ${es}`);
    html = html.replace(es, () => en);
  }
  const out = new URL(`site/public/${folder}/`, root);
  mkdirSync(out, { recursive: true });
  writeFileSync(new URL('index.html', out), html.replace('<!--INDICE-->', () => toc.join('')).replace('<!--TITULO-->', () => title).replace('<!--TEXTO-->', () => body.replace(title, '')));
}
write('docs/servidor.md', 'es/guia', 'Copiar');
write('docs/server.en.md', 'guide', 'Copy', EN);
