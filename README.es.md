<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Aedo: tus libros en voz alta</h1>
<p align="center">Tus PDF, libros y artículos en voz alta, con la voz de tu propio ordenador.</p>

**[Abrir Aedo](https://aedo.fyi/app/)** · **[Web](https://aedo.fyi/es/)** · **[Guía del servidor](docs/servidor.md)** · **[English](README.md)**

<p align="center">
  <img src="site/public/img/read-es.webp" width="30%" alt="Un libro abierto, con la frase que suena iluminada">
  <img src="site/public/img/library-es.webp" width="30%" alt="La biblioteca, con el libro por el que ibas">
  <img src="site/public/img/book-es.webp" width="30%" alt="La ficha de un libro, con su año, su género y otros parecidos">
</p>

Los aedos eran los poetas que cantaban historias en la antigua Grecia. Esta aplicación las lee: abres un documento en el móvil y un servidor que tienes en casa lo convierte en voz con tu tarjeta gráfica. No hay suscripción ni cuentas.

## Empezar

1. En el ordenador, instala el servidor.

   Linux y macOS:

   ```sh
   curl -fsSL https://aedo.fyi/install.sh | sh
   ```

   Windows, en PowerShell:

   ```powershell
   irm https://aedo.fyi/install.ps1 | iex
   ```

2. En Android, instala [la aplicación](https://aedo.fyi/dl/aedo.apk). En iPhone basta el navegador.
3. Escanea con el móvil el código QR que aparece al terminar.
4. Añade un documento y pulsa **Escuchar**.

La [guía](docs/servidor.md) explica cómo escuchar fuera de casa y qué hacer si algo falla.

## Qué hace

- Lee PDF, EPUB, Word, PowerPoint, LibreOffice, RTF, Markdown, HTML, texto y enlaces.
- Reconoce el texto de documentos escaneados y de fotos de páginas en papel.
- Ilumina la frase y la palabra que suenan. Toca una frase para saltar a ella.
- Ordena las columnas de los PDF y quita cabeceras, figuras e índices impresos. También muestra la hoja original.
- Recuerda por dónde ibas en cada documento.
- Descarga el audio de un libro entero, de unos capítulos o de unas horas para escucharlo sin conexión, y lo exporta como audiolibro (M4B, con capítulos y portada) o en MP3.
- Lee con la voz del dispositivo mientras no hay servidor, y sigue con ella si el servidor se apaga.
- Distingue libros de otros documentos y completa autor, año y género. La biblioteca se filtra por todo eso y por etiquetas y favoritos, y eliges cómo se agrupa y se ve.
- Encuentra clásicos gratis en Project Gutenberg y los añade a tu biblioteca.
- Busca los libros que ya tienes en el móvil o en una carpeta, y tú eliges cuáles añadir.
- Las notas a pie de página las lee otra voz, las anuncia la misma o no se leen. Se elige para los libros, para los artículos o para un documento.
- Deja poner notas en una frase, en unas palabras o en el libro entero, y las pasa a Word. Solo las ves tú, salvo las que dejes leer en casa.
- Recuerda dónde estabas mientras miras otra parte del libro, y te deja poner todos los marcapáginas que quieras.
- Dice en qué página estás y cuántas hay.
- Guarda libros en tu servidor para toda la casa, y cada persona va por donde va. Los que quieras, solo para ti. Tú pones el límite de espacio.
- Puede ser el servidor de una familia: cada uno dice quién es y elige si enseña lo que lee, sus libros o sus notas. Al empezar, nada.
- Cambia de aspecto con varios temas, cada uno con sus tonos de papiro, claro, oscuro y noche. Puedes crear el tuyo o traerlo de Omarchy o de T3 Code.
- Sugiere libros parecidos al que escuchas, o que cumplen un filtro cuando no tienes ninguno.
- En Linux funciona encerrado, la clave de cada dispositivo no viaja por la red al usarla y te avisa cuando se enlaza uno nuevo. La [guía](docs/servidor.md#seguridad) explica la forma más segura de usarlo y hasta dónde llega.
- Traduce el libro mientras lo lees, sin salir de él, y lo lee con una voz del otro idioma. El original queda a un toque.
- En una novela en español, averigua quién habla y da a cada personaje su voz. Lo que no quede claro lo marca, y lo corriges tocándolo.
- Enseña qué ocupa la tarjeta gráfica, y antes de un trabajo largo dice si cabe y cuánto tardará.
- Ofrece quince narradores propios en seis idiomas, más los de Kokoro.

## Cómo está hecho

| Carpeta | Contenido |
| --- | --- |
| [`app/`](app) | La aplicación: React y TypeScript. Está en inglés y en español. Funciona en el navegador y, con Capacitor, en Android. |
| [`server/`](server) | El servidor de voz: Python. Cada motor vive en su propio entorno. |
| [`site/`](site) | La web pública y los instaladores. |
| [`docs/`](docs) | La guía del servidor y las [notas de desarrollo](docs/desarrollo.md). |
| [`brand/`](brand) | El logotipo y los iconos. |

## Apoyar Aedo

Aedo es gratis. Si te resulta útil, puedes [apoyarlo en GitHub Sponsors](https://github.com/sponsors/Ismatse6). Para ayudar con el código, lee [cómo colaborar](CONTRIBUTING.md). Si encuentras un fallo de seguridad, [cuéntamelo en privado](SECURITY.md).

## Licencia

© 2026 ismatse6. Aedo es software libre con licencia [AGPL 3.0](LICENSE) o cualquier versión posterior: puedes usarlo, cambiarlo y compartirlo. Si distribuyes tu propia versión, o dejas que otros la usen por una red, tienes que ofrecerles su código con la misma licencia.

- **Narradores.** Las quince voces son sintéticas: se hicieron con Qwen3-TTS a partir de descripciones escritas, sin grabar a nadie. Tienen la misma licencia.
- **Tiendas de aplicaciones.** Un [permiso adicional](LICENSE-EXCEPTIONS.md) deja distribuir Aedo en ellas, siempre que su código siga disponible para todos.
- **Nombre y logotipo.** La licencia no los incluye. Si publicas tu propia versión, ponle otro nombre y otro logotipo.
- **Proyectos de otros.** Los modelos de voz, Qwen3-TTS y Kokoro, tienen licencia Apache 2.0. [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp), que mueve el primero, es MIT. Los modelos que traducen y reconocen personajes, Gemma 4 y Hy-MT3, tienen licencia Apache 2.0, y [llama.cpp](https://github.com/ggml-org/llama.cpp), que los mueve, es MIT. Kokoro instala además espeak-ng, que es GPL 3.0. Los demás están en la app, en **Ajustes**, **Acerca de Aedo**, **Licencias**.
