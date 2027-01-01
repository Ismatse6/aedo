// Una sola línea recorre la página: cuerda, hoja, móviles, balda, orden y lira.
{
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LANG = document.documentElement.lang;
  const say = (es, en) => (LANG === 'es' ? es : en);
  const $ = (id) => document.getElementById(id);
  const all = (q, from = document) => [...from.querySelectorAll(q)];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const SVG = 'http://www.w3.org/2000/svg';

  // ---- Sonido: la voz grabada y la nota de la cuerda ----
  const audio = new Audio();
  audio.preload = 'none';
  let ctx = null;
  let node = null;
  const data = new Uint8Array(512);
  function wake() {
    if (!ctx && window.AudioContext) {
      ctx = new AudioContext();
      node = ctx.createAnalyser();
      node.fftSize = 512;
      ctx.createMediaElementSource(audio).connect(node).connect(ctx.destination);
    }
    void ctx?.resume();
  }
  function loudness() {
    if (!node || audio.paused) return 0;
    node.getByteTimeDomainData(data);
    let max = 0;
    for (const v of data) max = Math.max(max, Math.abs(v - 128));
    return max / 128;
  }
  const SCALE = [0, 2, 4, 7, 9];
  /** Una cuerda pulsada (Karplus-Strong), afinada en una escala pentatónica. */
  function note(i, force = 1) {
    if (!ctx) return;
    const f = 146.8 * 2 ** ((SCALE[i % 5] + 12 * Math.floor(i / 5)) / 12);
    const rate = ctx.sampleRate;
    const n = Math.round(rate / f);
    const out = ctx.createBuffer(1, rate * 1.6, rate);
    const d = out.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = k < n ? Math.random() * 2 - 1 : 0.4975 * (d[k - n] + d[k - n + 1 < k ? k - n + 1 : k - n]);
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = 0.16 * clamp(force, 0.3, 1);
    src.buffer = out;
    src.connect(gain).connect(ctx.destination);
    src.start();
  }
  let onTick = null;
  let onEnd = null;
  function speak(src, tick, end) {
    onEnd?.();
    onTick = tick;
    onEnd = end;
    audio.src = src;
    void audio.play().catch(() => hush());
    run();
  }
  function hush() {
    audio.pause();
    const f = onEnd;
    onTick = onEnd = null;
    f?.();
  }
  audio.addEventListener('ended', hush);

  // ---- La cuerda ----
  const MODES = 12;
  class Cord {
    constructor(path, flat = true) {
      Object.assign(this, { path, flat, x: 0, y: 0, len: 1, held: null, waves: null, level: 0, t0: 0 });
    }
    /** Cuánto se separa del reposo en un punto (0 a 1). */
    at(u, t) {
      if (u <= 0 || u >= 1) return 0;
      if (this.held) return this.held.h * (u < this.held.d ? u / this.held.d : (1 - u) / (1 - this.held.d));
      let v = 0;
      if (this.waves) {
        const s = (t - this.t0) / 1000;
        for (let n = 1; n <= MODES; n++) v += this.waves[n - 1] * Math.sin(n * Math.PI * u) * Math.cos(n * 17 * s) * Math.exp(-(1.1 + n * 0.32) * s);
      }
      if (this.level > 0.01) v += this.level * 30 * Math.sin(Math.PI * u) * Math.sin(u * this.len * 0.021 - t * 0.017);
      return v;
    }
    pull(u, h) {
      this.held = { d: clamp(u, 0.03, 0.97), h: clamp(h, -120, 120) };
      run();
    }
    let(t = performance.now()) {
      if (!this.held) return 0;
      const { d, h } = this.held;
      this.held = null;
      this.t0 = t;
      this.waves = calm ? null : Array.from({ length: MODES }, (_, i) => (2 * h * Math.sin((i + 1) * Math.PI * d)) / ((i + 1) ** 2 * Math.PI ** 2 * d * (1 - d)));
      run();
      return Math.abs(h);
    }
    pluck(u, h) {
      this.pull(u, h);
      this.let();
    }
    /** Verdadero mientras se mueve. */
    draw(t) {
      if (this.waves && t - this.t0 > 3600) this.waves = null;
      const busy = this.held || this.waves || this.level > 0.01;
      const steps = busy ? Math.max(24, Math.round(this.len / 14)) : 1;
      const p = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const a = u * this.len;
        const o = this.at(u, t);
        p.push(this.flat ? `${(this.x + (this.back ? this.len - a : a)).toFixed(1)} ${(this.y + (this.back ? this.at(1 - u, t) : o)).toFixed(1)}` : `${(this.x + o).toFixed(1)} ${(this.y + a).toFixed(1)}`);
      }
      this.d = `M${p.join('L')}`;
      this.path.setAttribute('d', this.d);
      return busy;
    }
  }
  const line = $('line');
  const stroke = (parent = line) => parent.appendChild(document.createElementNS(SVG, 'path'));

  // ---- El recorrido ----
  const main = new Cord(stroke());
  const board = new Cord(stroke());
  board.back = true;
  const rails = Array.from({ length: 5 }, () => stroke());
  const beads = stroke($('beads'));
  const strings = [0, 1, 2].map(() => new Cord(stroke(), false));
  /** Tramos en el orden en que se dibujan. */
  let legs = [];
  let pen = 0;

  const spot = (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, r: r.right, t: r.top + scrollY, b: r.bottom + scrollY, w: r.width, h: r.height };
  };
  /** Une puntos con tramos rectos y esquinas redondeadas. */
  function route(points, r = 26) {
    let d = `M${points[0]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
      const [la, lc] = [Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
      const k = Math.min(r, la / 2, lc / 2);
      d += `L${b[0] + ((a[0] - b[0]) / la) * k} ${b[1] + ((a[1] - b[1]) / la) * k}Q${b} ${b[0] + ((c[0] - b[0]) / lc) * k} ${b[1] + ((c[1] - b[1]) / lc) * k}`;
    }
    return `${d}L${points.at(-1)}`;
  }

  function lay() {
    const W = document.documentElement.clientWidth;
    const rail = parseFloat(getComputedStyle(document.querySelector('.names')).right);
    const R = W - rail;
    const paper = $('sheet');
    const row = $('row');

    // 1. La cuerda, de borde a borde.
    const c = spot($('cord'));
    Object.assign(main, { x: 0, y: c.t + 74, len: R - 26 });
    main.top = c.t;
    // 2. Baja por la derecha y dibuja la hoja.
    const s = spot(paper);
    rails[0].setAttribute('d', `M${R - 26} ${main.y}Q${R} ${main.y} ${R} ${main.y + 26}L${R} ${s.t - 26}Q${R} ${s.t} ${R - 26} ${s.t}L${s.l + 26} ${s.t}Q${s.l} ${s.t} ${s.l} ${s.t + 26}L${s.l} ${s.b - 26}Q${s.l} ${s.b} ${s.l + 26} ${s.b}L${s.r - 26} ${s.b}Q${s.r} ${s.b} ${s.r} ${s.b - 26}L${s.r} ${s.t}`);
    // 3. Sale por debajo hacia la izquierda y enhebra los móviles.
    const f = spot(row);
    const shots = all('img', row).map((i) => ({ l: i.offsetLeft, t: i.offsetTop, w: i.offsetWidth, h: i.offsetHeight }));
    const base = f.t + shots[0].t + shots[0].h + 5;
    const mid = s.b + (spot(document.querySelector('.phones')).t - s.b) * 0.5;
    rails[1].setAttribute('d', route([[s.l + 60, s.b], [s.l + 60, mid], [rail, mid], [rail, base], [rail + 40, base]]));
    const wide = row.scrollWidth;
    const by = base - f.t;
    let d = `M${rail + 40} ${by}`;
    for (const p of shots) {
      const [l, r, t, q, m] = [p.l - 5, p.l + p.w + 5, p.t - 5, Math.min(34, p.w * 0.11 + 5), p.l + p.w / 2];
      d += `L${m} ${by}L${l + q} ${by}Q${l} ${by} ${l} ${by - q}L${l} ${t + q}Q${l} ${t} ${l + q} ${t}L${r - q} ${t}Q${r} ${t} ${r} ${t + q}L${r} ${by - q}Q${r} ${by} ${r - q} ${by}L${m} ${by}`;
    }
    beads.setAttribute('d', `${d}L${wide - rail - 26} ${by}`);
    // 4. Por la derecha hasta la balda.
    const b = spot($('board'));
    Object.assign(board, { x: rail + 26, y: b.t + 10, len: R - rail - 52 });
    rails[2].setAttribute('d', `M${R - 26} ${base}Q${R} ${base} ${R} ${base + 26}L${R} ${board.y - 26}Q${R} ${board.y} ${R - 26} ${board.y}`);
    // 5. De la balda a la orden, que se escribe sobre ella.
    const box = document.querySelector('.prompt');
    const o = spot([$('order'), box.querySelector('.touch')].find((e) => e.offsetWidth) ?? box);
    rails[3].setAttribute('d', `M${rail + 26} ${board.y}Q${rail} ${board.y} ${rail} ${board.y + 26}L${rail} ${o.b - 26}Q${rail} ${o.b} ${rail + 26} ${o.b}L${R - 26} ${o.b}`);
    // 6. Y termina siendo una lira.
    const y = spot($('lyre'));
    const k = y.w / 64;
    const at = (px, py) => `${(y.l + px * k).toFixed(1)} ${(y.t + py * k).toFixed(1)}`;
    const top = y.t + 9 * k;
    rails[4].setAttribute('d', `M${R - 26} ${o.b}Q${R} ${o.b} ${R} ${o.b + 26}L${R} ${top - 26}Q${R} ${top} ${R - 26} ${top}L${at(55, 9)}C${at(44, 14)} ${at(56, 26)} ${at(56, 37)}A${24 * k} ${18.5 * k} 0 0 1 ${at(8, 37)}C${at(8, 26)} ${at(20, 14)} ${at(9, 9)}`);
    strings.forEach((x, i) => Object.assign(x, { x: y.l + (20 + i * 12) * k, y: y.t + (i === 1 ? 14 : 20) * k, len: (i === 1 ? 41.300 : 34.2) * k }));

    const now = performance.now();
    for (const x of [main, board, ...strings]) x.draw(now);
    const paths = [main.path, rails[0], rails[1], beads, rails[2], board.path, rails[3], rails[4], ...strings.map((x) => x.path)];
    let from = 0;
    legs = paths.map((path) => {
      const len = path.getTotalLength();
      const tops = [];
      let most = 0;
      for (let i = 0; i <= 40; i++) tops.push((most = Math.max(most, path === main.path ? 0 : path === beads ? base - shots[0].h * 0.45 : path.getPointAtLength((len * i) / 40).y)));
      path.setAttribute('pathLength', '1');
      const leg = { path, len, from, tops };
      from += len;
      return leg;
    });
    goal();
  }

  let target = 0;
  function goal() {
    const tip = scrollY + innerHeight * 0.92;
    const end = scrollY + innerHeight > document.documentElement.scrollHeight - 60;
    target = 0;
    for (const l of legs) {
      const i = end ? 40 : l.tops.findLastIndex((y) => y <= tip);
      if (i < 0) break;
      target = l.from + (l.len * i) / 40;
      if (i < 40) break;
    }
    if (calm) pen = Math.max(pen, target);
    run();
  }
  function ink(dt) {
    if (pen < target) {
      const left = target - pen;
      pen = left > 9000 ? target - 3000 : Math.min(target, pen + Math.max(1500, left * 3.2) * dt);
    }
    for (const l of legs) {
      const p = clamp((pen - l.from) / l.len, 0, 1);
      if (l.p === p) continue;
      l.p = p;
      l.path.style.strokeDasharray = p === 1 ? 'none' : `${p} 2`;
      l.path.style.visibility = p ? 'visible' : 'hidden';
    }
    return pen < target;
  }

  // ---- Los narradores ----
  const ES = 'Háblame, Musa, de aquel varón de multiforme ingenio que, después de destruir la sacra ciudad de Troya, anduvo peregrinando larguísimo tiempo.';
  const EN = 'Tell me, O Muse, of that ingenious hero who travelled far and wide after he had sacked the famous town of Troy.';
  const VERSES = {
    marie: ['fr', 'Ô Muse, conte-moi l’aventure de l’Inventif, celui qui pilla Troie et qui, pendant des années, erra.'],
    talia: ['en', EN], orfeo: ['en', EN],
    safo: ['es', ES], anselmo: ['es', ES], demodoco: ['es', ES], tomas: ['es', ES],
    beatrice: ['it', 'Musa, quell’uom di multiforme ingegno dimmi, che molto errò, poich’ebbe a terra gittate d’Ilïòn le sacre torri.'],
    ines: ['pt', 'Fala-me, Musa, do homem astuto que tanto vagueou, depois de destruir a cidade sagrada de Troia.'],
    walther: ['de', 'Sage mir, Muse, die Taten des vielgewanderten Mannes, welcher so weit geirrt, nach der heiligen Troja Zerstörung.'],
  };
  const names = all('[data-voice]');
  const cord = $('cord');
  const ride = cord.querySelector('textPath');
  const FAR = 4000;
  let verse = null;
  const label = (b) => `${b.querySelector('b').textContent}, ${b.querySelector('small').textContent.replace(/^./, (c) => (LANG === 'es' ? c.toLowerCase() : c))}`;

  function recite(b) {
    wake();
    if (verse?.b === b) return hush();
    const [lang, text] = VERSES[b.dataset.voice];
    const words = text.split(' ').map((w, i) => {
      const s = document.createElementNS(SVG, 'tspan');
      s.textContent = (i ? ' ' : '') + w;
      return s;
    });
    hush();
    ride.parentNode.setAttribute('lang', lang);
    ride.replaceChildren(...words);
    // Cada palabra ocupa un tiempo parecido a su longitud; las comas piden una pausa.
    const size = words.map((w) => w.textContent.length + (/[,.]$/.test(w.textContent) ? 5 : 1));
    const total = size.reduce((a, n) => a + n, 0);
    let sum = 0;
    const from = size.map((n) => ((sum += n) - n) / total);
    const ends = [];
    let x = 0;
    for (const w of words) ends.push((x += w.getComputedTextLength()));
    b.setAttribute('aria-pressed', 'true');
    cord.classList.add('reading');
    $('verse').lang = lang;
    $('verse').textContent = `${label(b)}: ${text}`;
    $('tip').textContent = label(b);
    const start = main.len * 0.34;
    verse = { b, x: start };
    speak(
      `/voces/${b.dataset.voice}.mp3`,
      (at) => {
        const f = at / (audio.duration || 12);
        const i = Math.max(0, from.findLastIndex((v) => v <= f));
        const inside = clamp((f - from[i]) / ((from[i + 1] ?? 1) - from[i]), 0, 1);
        const done = (ends[i - 1] ?? 0) + inside * (ends[i] - (ends[i - 1] ?? 0));
        // El texto corre por la cuerda y la palabra que suena queda siempre a la misma altura.
        verse.x += (start - done - verse.x) * 0.16;
        ride.setAttribute('startOffset', String(FAR + verse.x));
        words.forEach((w, j) => w.setAttribute('class', j === i ? 'now' : j < i ? 'said' : ''));
      },
      () => {
        b.setAttribute('aria-pressed', 'false');
        cord.classList.remove('reading');
        $('tip').textContent = say('Tira de la cuerda', 'Pull the string');
        verse = null;
      },
    );
    ride.setAttribute('startOffset', String(FAR + start));
  }

  let grip = null;
  const here = (e) => {
    const r = cord.getBoundingClientRect();
    return { u: (e.clientX - r.left - main.x) / main.len, dy: e.clientY - r.top - 74, i: clamp(Math.floor(((e.clientX - r.left) / (main.len + 26)) * 10), 0, 9) };
  };
  cord.addEventListener('pointerdown', (e) => {
    wake();
    const h = here(e);
    grip = { y: e.clientY, i: h.i, moved: false };
    cord.setPointerCapture(e.pointerId);
    cord.classList.add('held');
    main.pull(h.u, clamp(h.dy, -26, 26));
  });
  cord.addEventListener('pointermove', (e) => {
    const h = here(e);
    if (grip) {
      if (Math.abs(e.clientY - grip.y) > 6) grip.moved = true;
      grip.i = h.i;
      main.pull(h.u, h.dy);
      $('tip').textContent = label(names[h.i]);
    } else if (e.pointerType === 'mouse' && Math.abs(h.dy) < 10 && !main.held && !verse && !main.waves) main.pluck(h.u, 9);
  });
  const drop = (e) => {
    if (!grip) return;
    const { i } = grip;
    grip = null;
    cord.classList.remove('held');
    const force = main.let();
    // En un móvil, seguir bajando por la página no es tocar la cuerda.
    if (e.type === 'pointercancel') return void (verse || ($('tip').textContent = say('Tira de la cuerda', 'Pull the string')));
    note(i, force / 60);
    recite(names[i]);
  };
  cord.addEventListener('pointerup', drop);
  cord.addEventListener('pointercancel', drop);
  // Con teclado o con un lector de pantalla no hay arrastre.
  names.forEach((b, i) => b.addEventListener('click', (e) => {
    if (e.detail) return;
    main.pluck((i + 0.5) / 10, 50);
    wake();
    note(i, 0.8);
    recite(b);
  }));

  // ---- La hoja ----
  const sheet = $('sheet');
  const words = [];
  {
    const walk = document.createTreeWalker(sheet.querySelector('.body'), NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest('.j') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    const nodes = [];
    while (walk.nextNode()) nodes.push(walk.currentNode);
    for (const n of nodes) {
      const parts = document.createDocumentFragment();
      n.data.split(/(\s+)/).forEach((p, i) => {
        if (!p.trim() || (!i && words.length && /^\p{P}+$/u.test(p))) return parts.append(p);
        const w = document.createElement('span');
        w.className = 'w';
        w.textContent = p;
        parts.append(w);
        words.push(w);
      });
      n.replaceWith(parts);
    }
  }
  let clean = false;
  let later = 0;
  function tidy(on) {
    clean = on;
    clearTimeout(later);
    if (!on) return sheet.classList.remove('gone', 'strike');
    sheet.classList.add('strike');
    later = setTimeout(() => sheet.classList.add('gone'), calm ? 0 : 900);
  }
  const redo = $('redo');
  const flip = (on) => {
    tidy(on);
    redo.textContent = on ? say('Verla como se imprimió', 'See it as printed') : say('Quitar lo que sobra', 'Take out the clutter');
  };
  redo.addEventListener('click', () => flip(!clean));
  let marks = null;
  const hear = $('hear');
  hear.addEventListener('click', async () => {
    wake();
    if (hear.dataset.on) return hush();
    flip(true);
    marks ??= await fetch(`/voces/${LANG}/page.json`).then((r) => r.json()).catch(() => null);
    if (!marks) return;
    const m = marks.paper;
    speak(
      `/voces/${LANG}/paper.mp3?v=${m.v}`,
      (at) => {
        const i = m.at.findLastIndex((x) => x <= at + 0.05);
        words.forEach((w, j) => w.classList.toggle('now', j === i));
      },
      () => {
        words.forEach((w) => w.classList.remove('now'));
        delete hear.dataset.on;
        hear.textContent = say('Escuchar la página', 'Hear the page');
      },
    );
    hear.dataset.on = '1';
    hear.textContent = say('Parar', 'Stop');
  });

  // ---- La estantería ----
  const shelf = $('shelf');
  const shelfbox = $('shelfbox');
  const books = all('li', shelf);
  function hop(t) {
    if (!board.held && !board.waves) {
      if (shelf.dataset.up) {
        delete shelf.dataset.up;
        books.forEach((b) => (b.style.transform = ''));
      }
      return;
    }
    shelf.dataset.up = '1';
    const pan = shelfbox.scrollLeft;
    for (const b of books) {
      const u = (b.offsetLeft + b.offsetWidth / 2 - pan - board.x) / board.len;
      const y = board.at(u, t);
      const next = board.at(u + 0.02, t);
      b.style.transform = `translateY(${(y < 0 ? y * 1.5 : y).toFixed(1)}px) rotate(${(((next - y) / (board.len * 0.02)) * 26).toFixed(2)}deg)`;
    }
  }
  let filter = '';
  $('chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    filter = filter === b.dataset.f ? '' : b.dataset.f;
    for (const x of all('[data-f]', $('chips'))) x.setAttribute('aria-pressed', String(x.dataset.f === filter));
    const fits = (s) => !filter || s.dataset.who === filter || s.dataset.kind === filter || Math.floor(+s.dataset.year / 10) * 10 === +filter;
    let n = 0;
    for (const s of books) {
      const ok = fits(s);
      n += ok;
      s.classList.toggle('off', !ok);
      s.setAttribute('aria-hidden', String(!ok));
    }
    shelfbox.scrollTo({ left: 0 });
    board.pluck(0.5, -34);
    $('count').textContent = filter ? `${n} ${say(n === 1 ? 'libro' : 'libros', n === 1 ? 'book' : 'books')}` : say('Aedo averigua el autor, el año y el género de cada libro.', 'Aedo finds the author, the year and the genre of every book.');
  });
  $('shake').addEventListener('click', () => {
    wake();
    note(2);
    note(6);
    board.pluck(0.3 + Math.random() * 0.4, -80);
  });
  let plank = false;
  const over = (e) => {
    const r = $('board').getBoundingClientRect();
    return [(e.clientX - r.left - board.x) / board.len, e.clientY - r.top - 10];
  };
  $('board').addEventListener('pointerdown', (e) => {
    wake();
    plank = true;
    $('board').setPointerCapture(e.pointerId);
    board.pull(...over(e));
  });
  $('board').addEventListener('pointermove', (e) => plank && board.pull(...over(e)));
  for (const n of ['pointerup', 'pointercancel']) $('board').addEventListener(n, () => {
    if (!plank) return;
    plank = false;
    const force = board.let();
    if (n === 'pointerup') note(Math.round((1 - clamp(force / 120, 0, 1)) * 6), force / 60);
  });

  // ---- La lira ----
  const lyre = $('lyre');
  const strum = (e) => {
    const r = lyre.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * 64;
    const i = Math.round((px - 20) / 12);
    if (i < 0 || i > 2 || Math.abs(px - 20 - i * 12) > 4) return void (lyre.last = -1);
    if (lyre.last === i && e.type !== 'pointerdown') return;
    lyre.last = i;
    strings[i].pluck(0.5, 16);
    note([4, 0, 2][i] + 2, 0.7);
  };
  lyre.addEventListener('pointermove', strum);
  lyre.addEventListener('pointerdown', (e) => (wake(), strum(e)));

  // ---- La orden ----
  const ORDERS = {
    unix: ['curl -fsSL https://aedo.fyi/install.sh | sh', say('Pégala en la terminal. No uses sudo.', 'Paste it in the terminal. Don’t use sudo.')],
    windows: ['irm https://aedo.fyi/install.ps1 | iex', say('Pégala en PowerShell, que está en el menú Inicio.', 'Paste it in PowerShell, which is in the Start menu.')],
  };
  const pick = (os) => {
    $('order').firstChild.textContent = ORDERS[os][0];
    $('where').textContent = ORDERS[os][1];
    for (const b of all('[data-os]')) b.setAttribute('aria-pressed', String(b.dataset.os === os));
  };
  for (const b of all('[data-os]')) b.addEventListener('click', () => pick(b.dataset.os));
  if (/Windows/.test(navigator.userAgent)) pick('windows');
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('order').textContent);
      $('copy').textContent = say('Copiado', 'Copied');
    } catch {
      getSelection().selectAllChildren($('order'));
      $('copy').textContent = say('Pulsa Ctrl+C', 'Press Ctrl+C');
    }
    setTimeout(() => ($('copy').textContent = say('Copiar', 'Copy')), 1800);
  });

  // ---- Todo lo que se mueve, en un solo reloj ----
  let raf = 0;
  let last = 0;
  function run() {
    raf ||= requestAnimationFrame(frame);
  }
  function frame(t) {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    const live = !audio.paused;
    const level = loudness();
    main.level = verse && live && !calm ? main.level + (level - main.level) * 0.3 : main.level * 0.86;
    let busy = live || main.level > 0.01;
    if (main.draw(t)) busy = true;
    if (busy || main.moved) {
      // El texto monta sobre la misma curva, prolongada fuera de la pantalla para que entre y salga.
      const y = main.top;
      $('ridepath').setAttribute('d', `M${-FAR} 74L${main.d.slice(1).split('L').map((p) => { const [a, b] = p.split(' '); return `${a} ${(b - y).toFixed(1)}`; }).join('L')}L${main.len + FAR} 74`);
      names.forEach((b, i) => b.style.setProperty('--dy', `${main.at(((i + 0.5) * (main.len + 26)) / 10 / main.len, t).toFixed(1)}px`));
      main.moved = busy;
    }
    if (board.draw(t)) busy = true;
    hop(t);
    for (const s of strings) if (s.draw(t)) busy = true;
    if (live) onTick?.(audio.currentTime);
    if (ink(dt)) busy = true;
    if (busy) run();
  }

  // El color de la página es el de la parte que tiene delante.
  const grounds = all('section[data-ground]');
  const theme = document.querySelector('meta[name="theme-color"]');
  function ground() {
    const y = innerHeight * 0.52;
    const s = grounds.findLast((x) => x.getBoundingClientRect().top <= y) ?? grounds[0];
    if (document.body.dataset.ground === s.dataset.ground) return;
    document.body.dataset.ground = s.dataset.ground;
    theme.content = { wine: '#6d1436', paper: '#ffffff', ink: '#171115', sun: '#ffc94d' }[s.dataset.ground];
  }
  addEventListener('scroll', () => (ground(), goal()), { passive: true });
  new IntersectionObserver(([e], me) => {
    if (!e.isIntersecting) return;
    me.disconnect();
    setTimeout(() => clean || flip(true), 1500);
  }, { threshold: 0.8 }).observe(sheet);

  sheet.style.setProperty('--room', `${sheet.offsetHeight}px`);
  main.moved = true;
  lay();
  ground();
  // La cuerda se presenta sola: nadie tira de algo que parece un adorno.
  if (!calm) setTimeout(() => scrollY < 200 && !main.held && !verse && main.pluck(0.32, -52), 1100);
  let width = innerWidth;
  const again = () => {
    if (innerWidth !== width) {
      width = innerWidth;
      const was = sheet.className;
      sheet.className = 'sheet';
      sheet.style.setProperty('--room', '0');
      sheet.style.setProperty('--room', `${sheet.offsetHeight}px`);
      sheet.className = was;
    }
    lay();
  };
  new ResizeObserver(again).observe(document.body);
  addEventListener('resize', again);
  void document.fonts?.ready.then(again);
}
