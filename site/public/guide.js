const say = (es, en) => (document.documentElement.lang === 'en' ? en : es);

// Copiar órdenes
for (const b of document.querySelectorAll('[data-copy]'))
  b.addEventListener('click', async () => {
    const text = b.parentElement.querySelector('code').textContent;
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = say('Copiado', 'Copied');
    } catch {
      getSelection().selectAllChildren(b.parentElement.querySelector('code'));
      b.textContent = say('Pulsa Ctrl+C', 'Press Ctrl+C');
    }
    setTimeout(() => (b.textContent = say('Copiar', 'Copy')), 1800);
  });
