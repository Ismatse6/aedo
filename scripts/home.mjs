// La portada de la web, en inglés (/) y en español (/es/): una sola línea que es cuerda, hoja, móvil,
// estantería y lira. Cada texto va con su traducción al lado.
// La hoja (data-say) la lee un narrador: si cambias su texto, vuelve a grabarlo con scripts/narrate.py.
import { mkdirSync, writeFileSync } from 'node:fs';

const SITE = 'https://aedo.fyi';
const mark = '<svg viewBox="0 0 64 64" width="30" height="30" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path stroke-width="6.5" d="M9 9C20 14 8 26 8 37a24 18.5 0 0 0 48 0C56 26 44 14 55 9"/><path stroke-width="5" d="M24 29v13M32 19v27M40 29v13"/></svg>';

const NARRATORS = [
  ['marie', 'Marie', 'French', 'Francés'],
  ['talia', 'Thalia', 'American English', 'Inglés de EE. UU.'],
  ['safo', 'Safo', 'Spanish', 'Español'],
  ['anselmo', 'Píndaro', 'Spanish', 'Español'],
  ['demodoco', 'Demódoco', 'Spanish', 'Español'],
  ['tomas', 'Alceo', 'Spanish', 'Español'],
  ['orfeo', 'Orpheus', 'British English', 'Inglés británico'],
  ['beatrice', 'Beatrice', 'Italian', 'Italiano'],
  ['ines', 'Inês', 'Portuguese', 'Portugués'],
  ['walther', 'Walther', 'German', 'Alemán'],
];

// Título, autor, año, género y largo del lomo. Los tres últimos no están en la estantería: se sugieren.
const BOOKS = [
  ['Pride and Prejudice', 'Orgullo y prejuicio', 'Jane Austen', 1813, 'romance', 46, 'w'],
  ['Emma', 'Emma', 'Jane Austen', 1815, 'romance', 50, 'k'],
  ['Frankenstein', 'Frankenstein', 'Mary Shelley', 1818, 'horror', 38, 'p'],
  ['Jane Eyre', 'Jane Eyre', 'Charlotte Brontë', 1847, 'romance', 52, 'b'],
  ['Wuthering Heights', 'Cumbres borrascosas', 'Emily Brontë', 1847, 'romance', 44, 'r'],
  ['Moby-Dick', 'Moby-Dick', 'Herman Melville', 1851, 'adventure', 62, 'w'],
  ['Great Expectations', 'Grandes esperanzas', 'Charles Dickens', 1861, 'fiction', 54, 'k'],
  ['Journey to the Center of the Earth', 'Viaje al centro de la Tierra', 'Jules Verne', 1864, 'scifi', 40, 'b'],
  ['Alice’s Adventures in Wonderland', 'Alicia en el país de las maravillas', 'Lewis Carroll', 1865, 'fantasy', 34, 'p'],
  ['Crime and Punishment', 'Crimen y castigo', 'Fyodor Dostoevsky', 1866, 'fiction', 60, 'w'],
  ['Little Women', 'Mujercitas', 'Louisa May Alcott', 1868, 'fiction', 48, 'r'],
  ['Anna Karenina', 'Ana Karenina', 'Leo Tolstoy', 1878, 'romance', 66, 'k'],
  ['Treasure Island', 'La isla del tesoro', 'R. L. Stevenson', 1883, 'adventure', 40, 'b'],
  ['La Regenta', 'La Regenta', 'Leopoldo Alas', 1884, 'fiction', 62, 'w'],
  ['Jekyll and Hyde', 'Jekyll y Hyde', 'R. L. Stevenson', 1886, 'horror', 30, 'k'],
  ['The Picture of Dorian Gray', 'El retrato de Dorian Gray', 'Oscar Wilde', 1890, 'horror', 42, 'r'],
  ['The Time Machine', 'La máquina del tiempo', 'H. G. Wells', 1895, 'scifi', 32, 'p'],
  ['Dracula', 'Drácula', 'Bram Stoker', 1897, 'horror', 54, 'w'],
  ['The War of the Worlds', 'La guerra de los mundos', 'H. G. Wells', 1898, 'scifi', 40, 'b'],
  ['The Hound of the Baskervilles', 'El sabueso de los Baskerville', 'Arthur Conan Doyle', 1902, 'fiction', 42, 'k'],
  ['Mrs Dalloway', 'La señora Dalloway', 'Virginia Woolf', 1925, 'fiction', 44, 'g'],
  ['The Great Gatsby', 'El gran Gatsby', 'F. Scott Fitzgerald', 1925, 'fiction', 42, 'g'],
  ['The Trial', 'El proceso', 'Franz Kafka', 1925, 'fiction', 44, 'g'],
];

function home(lang) {
  const en = lang === 'en';
  const t = (e, s) => (en ? e : s);
  const guide = en ? '/guide/' : '/es/guia/';
  const root = en ? '/' : '/es/';
  const shot = (name, alt, text) => `<li><figure><img src="/img/${name}-${lang}.webp" width="824" height="1660" loading="lazy" alt="${alt}"><figcaption>${text}</figcaption></figure></li>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t('Aedo: your books, read aloud', 'Aedo: tus libros en voz alta')}</title>
<meta name="description" content="${t('Aedo reads PDFs, ebooks and articles aloud in a natural voice made by your own computer. Free, with no account.', 'Aedo lee en voz alta tus PDF, libros y artículos con una voz natural que crea tu propio ordenador. Gratis y sin cuentas.')}">
<meta name="theme-color" content="#6d1436">
<meta property="og:title" content="${t('Aedo: your books, read aloud', 'Aedo: tus libros en voz alta')}">
<meta property="og:description" content="${t('PDFs, ebooks and articles, read aloud by your own computer.', 'PDF, libros y artículos, leídos en voz alta por tu propio ordenador.')}">
<meta property="og:image" content="${SITE}/img/card-${lang}.png">
<meta property="og:type" content="website">
<link rel="canonical" href="${SITE}${root}">
<link rel="alternate" hreflang="en" href="${SITE}/">
<link rel="alternate" hreflang="es" href="${SITE}/es/">
<link rel="alternate" hreflang="x-default" href="${SITE}/">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/commissioner.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/home.css">
</head>
<body data-ground="wine">
<svg id="line" aria-hidden="true"></svg>
<main>
<section class="hero" data-ground="wine">
  <header>
    <a class="brand" href="${root}">${mark}Aedo</a>
    <a href="#install">${t('Install', 'Instalar')}</a>
    <a class="go" href="/app/">${t('Open Aedo', 'Abrir Aedo')}</a>
  </header>
  <div class="say">
    <h1>${t('Aedo reads your books to you', 'Aedo te lee tus libros')}</h1>
    <p>${t('PDFs, ebooks and web pages, in a voice made by your own computer. Free.', 'PDF, libros electrónicos y páginas web, con una voz que crea tu propio ordenador. Gratis.')}</p>
  </div>
  <div class="cord" id="cord">
    <svg id="ride" aria-hidden="true"><path id="ridepath"/><text dy="-20"><textPath href="#ridepath"></textPath></text></svg>
    <div class="names" role="group" aria-label="${t('Narrators. Each one reads the opening of the Odyssey.', 'Narradores. Cada uno lee el comienzo de la Odisea.')}">
      ${NARRATORS.map(([id, name, e, s]) => `<button type="button" data-voice="${id}" aria-pressed="false"><b>${name}</b><small>${t(e, s)}</small></button>`).join('\n      ')}
    </div>
    <p class="tip" id="tip">${t('Pull the string', 'Tira de la cuerda')}</p>
  </div>
  <p class="sr" id="verse" aria-live="polite"></p>
</section>

<section class="skip" data-ground="paper">
  <div class="col">
    <h2>${t('It skips what you would skip', 'Se salta lo que tú te saltarías')}</h2>
    <p>${t('Page numbers, headers and citations. Footnotes too, unless you want another voice to read them.', 'Números de página, cabeceras y citas. Las notas al pie también, salvo que quieras que las lea otra voz.')}</p>
    <div class="acts"><button type="button" class="btn" id="hear">${t('Hear the page', 'Escuchar la página')}</button><button type="button" class="btn bare" id="redo">${t('See it as printed', 'Verla como se imprimió')}</button></div>
  </div>
  <div class="sheet" id="sheet">
    <p class="j run"><span>${t('Studies in Oral Verse, vol. 12', 'Estudios de verso oral, vol. 12')}</span><span>214</span></p>
    <p class="body" data-say="paper">${t(
      'In 1935 a farmer called Avdo Međedović sang Milman Parry a story of more than twelve thousand lines.<sup class="j">[3]</sup> He could not read. He had not learned it word for word either: he put the story together as he sang, out of phrases that every singer knew<span class="j"> (Parry 1971; Foley 1988)</span>. Parry believed that Homer had worked the same way. The Greeks had a word for singers like him, and in Spanish and Italian it became aedo.',
      'En 1935, un campesino llamado Avdo Međedović le cantó a Milman Parry una historia de más de doce mil versos.<sup class="j">[3]</sup> No sabía leer. Tampoco se la había aprendido palabra por palabra: la iba componiendo mientras cantaba, con frases que todos los cantores conocían<span class="j"> (Parry 1971; Foley 1988)</span>. Parry creía que Homero había trabajado igual. Los griegos tenían un nombre para los cantores como él: aedos.',
    )}</p>
    <p class="j note">3. A. B. Lord, <i>The Singer of Tales</i>, Harvard University Press, 1960.</p>
  </div>
</section>

<section class="phones" data-ground="ink">
  <h2>${t('Read along, or put the phone away', 'Síguelo en la pantalla o guarda el móvil')}</h2>
  <div class="row" id="row" tabindex="0" role="region" aria-label="${t('Screenshots of Aedo', 'Capturas de Aedo')}"><div class="track"><svg id="beads" aria-hidden="true"></svg><ul>
    ${shot('read', t('Reading screen with the current sentence highlighted', 'Pantalla de lectura con la frase actual resaltada'), t('Tap a sentence and the voice goes there.', 'Toca una frase y la voz va allí.'))}
    ${shot('library', t('Library with book covers and filters', 'Biblioteca con portadas y filtros'), t('Every book opens where you left it.', 'Cada libro se abre donde lo dejaste.'))}
    ${shot('book', t('Details of a book, with its year, genre and similar books', 'Ficha de un libro, con su año, su género y libros parecidos'), t('Author, year and genre, filled in for you.', 'Autor, año y género, ya rellenos.'))}
    ${shot('voices', t('List of narrators', 'Lista de narradores'), t('Fifteen voices in six languages.', 'Quince voces en seis idiomas.'))}
    ${shot('cast', t('The characters of a novel, each one with a voice', 'Los personajes de una novela, cada uno con su voz'), t('In Spanish, every character has a voice.', 'Cada personaje, con su voz.'))}
    ${shot('night', t('Reading screen in the night theme', 'Pantalla de lectura con el tema de noche'), t('A timer for falling asleep.', 'Un temporizador para dormirte.'))}
  </ul></div></div>
</section>

<section class="books" data-ground="sun">
  <h2>${t('Your shelf sorts itself', 'Tu estantería se ordena sola')}</h2>
  <div class="chips" id="chips" role="group" aria-label="${t('Filter the shelf', 'Filtrar la estantería')}">
    ${[['1890', t('1890s', 'Años 1890')], ['Jane Austen', 'Jane Austen'], ['horror', t('Horror', 'Terror')], ['scifi', t('Science fiction', 'Ciencia ficción')]].map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="false">${l}</button>`).join('')}
    <button type="button" class="shake" id="shake">${t('Pluck the shelf', 'Dale un toque a la balda')}</button>
  </div>
  <div class="shelfbox" id="shelfbox" tabindex="0" role="region" aria-label="${t('A shelf of books', 'Una estantería con libros')}"><ul id="shelf">
    ${BOOKS.filter((b) => b[6] !== 'g').map(([e, s, who, year, kind, w, c]) => `<li class="${c}" style="--w:${w}px;--h:${230 + ((w * 37 + year) % 90)}px" data-year="${year}" data-who="${who}" data-kind="${kind}"><b>${t(e, s)}</b><small>${year}</small></li>`).join('\n    ')}
  </ul></div>
  <div class="board" id="board"></div>
  <p class="under" id="count" aria-live="polite">${t('Aedo finds the author, the year and the genre of every book.', 'Aedo averigua el autor, el año y el género de cada libro.')}</p>
</section>

<section class="install" id="install" data-ground="paper">
  <div class="col">
    <h2>${t('Give it a better voice', 'Dale una voz mejor')}</h2>
    <p>${t('Aedo starts with the voice your device already has. For a voice like the ones above, install a small program on a computer at home.', 'Aedo empieza con la voz que ya trae tu dispositivo. Para tener una como las de arriba, instala un programa pequeño en un ordenador de casa.')}</p>
  </div>
  <div class="prompt">
    <p class="touch">${t('On that computer, open <b>aedo.fyi</b> and copy the line you will find there.', 'En ese ordenador, abre <b>aedo.fyi/es</b> y copia la línea que verás allí.')}</p>
    <div class="desk">
      <div class="os" role="group" aria-label="${t('System', 'Sistema')}"><button type="button" data-os="unix" aria-pressed="true">${t('Linux and Mac', 'Linux y Mac')}</button><button type="button" data-os="windows" aria-pressed="false">Windows</button><button type="button" id="copy">${t('Copy', 'Copiar')}</button></div>
      <pre id="order" tabindex="0"><code>curl -fsSL ${SITE}/install.sh | sh</code></pre>
      <p class="where" id="where">${t('Paste it in the terminal. Don’t use sudo.', 'Pégala en la terminal. No uses sudo.')}</p>
    </div>
  </div>
  <ul class="get">
    <li><p>${t('It downloads up to 3 GB and then shows a code. Scan it with your phone and Aedo opens, already connected.', 'Descarga hasta 3 GB y luego enseña un código. Escanéalo con el móvil y se abre Aedo, ya conectado.')}</p><a href="${guide}">${t('Read the guide', 'Leer la guía')}</a></li>
    <li id="android"><p>${t('On Android, Aedo is an app that reads with the screen off. Your phone will ask you to allow apps from outside Google Play.', 'En Android, Aedo es una app que lee con la pantalla apagada. El móvil te pedirá permiso para instalar apps de fuera de Google Play.')}</p><a href="/dl/aedo.apk">${t('Download for Android', 'Descargar para Android')}</a></li>
    <li><p>${t('On iPhone, iPad and computers, it runs in the browser.', 'En iPhone, iPad y ordenador funciona en el navegador.')}</p><a href="/app/">${t('Open in the browser', 'Abrir en el navegador')}</a></li>
  </ul>
</section>

<section class="home" data-ground="paper">
  <h2>${t('Your books stay on your phone', 'Tus libros se quedan en tu móvil')}</h2>
  <p>${t('Your computer at home gets the sentence you are about to hear and forgets it. It only keeps the books you upload to share with your household, and the notes you want them to read. Only the title and author of each book go out to the internet, to the public catalogue Open Library, and you can turn that off. There is no account and no subscription.', 'Tu ordenador de casa recibe la frase que vas a oír y la olvida. Solo guarda los libros que subas para compartirlos en casa y las notas que quieras enseñar. A internet solo salen el título y el autor de cada libro, hacia el catálogo público Open Library, y se puede apagar. No hay cuentas ni suscripción.')}</p>
</section>

<section class="end" data-ground="wine">
  <div class="lyre" id="lyre"></div>
  <a class="btn" href="/app/">${t('Open Aedo', 'Abrir Aedo')}</a>
  <footer><a href="${guide}">${t('Server guide', 'Guía del servidor')}</a><a href="/dl/aedo.apk">${t('Aedo for Android', 'Aedo para Android')}</a><a href="/app/#/settings/licenses">${t('Licences', 'Licencias')}</a><a href="${guide}${t('#privacy', '#privacidad')}">${t('Privacy', 'Privacidad')}</a><a href="https://github.com/sponsors/Ismatse6">${t('Support Aedo', 'Apoyar Aedo')}</a><a href="${t('/es/', '/')}" lang="${t('es', 'en')}" hreflang="${t('es', 'en')}">${t('Español', 'English')}</a></footer>
</section>
</main>
<script src="/home.js" defer></script>
</body>
</html>
`;
}

for (const [lang, folder] of [['en', ''], ['es', 'es/']]) {
  const out = new URL(`../site/public/${folder}`, import.meta.url);
  mkdirSync(out, { recursive: true });
  writeFileSync(new URL('index.html', out), home(lang));
}
