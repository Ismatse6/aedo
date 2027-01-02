<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Aedo: your books, read aloud</h1>
<p align="center">Your PDFs, books and articles, read aloud by your own computer.</p>

**[Open Aedo](https://aedo.fyi/app/)** · **[Website](https://aedo.fyi)** · **[Server guide](docs/server.en.md)** · **[Español](README.es.md)**

<p align="center">
  <img src="site/public/img/read-en.webp" width="30%" alt="An open book with the current sentence highlighted">
  <img src="site/public/img/library-en.webp" width="30%" alt="The library, with the book you were listening to">
  <img src="site/public/img/book-en.webp" width="30%" alt="The details of a book: year, genre and similar books">
</p>

In ancient Greece, an aoidos (*aedo* in Spanish) was a poet who sang stories. This app reads them: you open a document on your phone, and a server you keep at home turns it into speech with your graphics card. There is no subscription and no account.

## Getting started

1. Install the server on your computer.

   Linux and macOS:

   ```sh
   curl -fsSL https://aedo.fyi/install.sh | sh
   ```

   Windows, in PowerShell:

   ```powershell
   irm https://aedo.fyi/install.ps1 | iex
   ```

2. On Android, install [the app](https://aedo.fyi/dl/aedo.apk). On iPhone, the browser is enough.
3. With your phone, scan the QR code shown at the end.
4. Add a document and press **Listen**.

You can also skip the server and start with your device's own voice. The [guide](docs/server.en.md) explains how to listen away from home and what to do if something fails.

## What it does

- Reads PDF, EPUB, Word, PowerPoint, LibreOffice, RTF, Markdown, HTML, plain text and links.
- Recognises the text in scanned documents and photos of paper pages.
- Highlights the sentence and the word being read. Tap a sentence to jump to it.
- Puts PDF columns in order and removes headers, figures and printed indexes. It can also show the original page.
- Remembers where you were in each document.
- Downloads the audio of a whole book, some chapters or a few hours, to listen without a connection, and exports it as an audiobook (M4B, with chapters and cover) or as MP3.
- Reads with the device's own voice while there is no server, and carries on with it if the server goes off.
- Tells books from other documents and fills in author, year and genre. The library filters by all of them, and by tags and favourites, and you choose how it is grouped and how it looks.
- Finds free classics on Project Gutenberg and adds them to your library.
- Finds the books already on your phone or in a folder, and you choose which to add.
- Footnotes are read by another voice, announced by the same one, or left out. You choose for books, for papers or for a single document.
- Lets you put notes on a sentence, on a few words or on the whole book, and exports them to Word. Only you can see them, except those you let your household read.
- Remembers where you were while you look at another part of the book, and lets you put as many bookmarks as you want.
- Carries where you are, your bookmarks and your notes between your own devices, through your server, if you turn it on.
- Saves your whole library in a single file, and brings it back on any device.
- Tells you which page you are on, and how many there are.
- Keeps books on your server for the whole household, each person with their own place. Any you like, only for you. You set how much space they can take.
- Can be a family's server: each one says who they are and chooses whether to show what they read, their books or their notes. To begin with, nothing.
- Changes its look with several themes, each with its papyrus, light, dark and night tones. You can make your own or import one from Omarchy or T3 Code.
- Suggests books like the one you are listening to, or that fit a filter when you have none.
- Runs sealed on Linux, doesn't send a device's key over the network when it is used, and tells you when a new one is linked. The [guide](docs/server.en.md#security) explains the safest way to use it, and where it stops.
- Translates the book as you read it, without leaving it, and reads it with a voice of the other language. The original is one tap away.
- In a novel in Spanish, works out who is speaking and gives each character a voice. What is not clear gets a mark, and you correct it with a tap.
- Shows what takes the memory of the graphics card and, before a long job, says whether it fits and how long it will take.
- Has fifteen narrators of its own in six languages, plus those of Kokoro.

## How it is made

| Folder | Contents |
| --- | --- |
| [`app/`](app) | The app: React and TypeScript, in English and Spanish. Runs in the browser and, with Capacitor, on Android. |
| [`server/`](server) | The voice server: Python. Each engine lives in its own environment. |
| [`site/`](site) | The public website and the installers. |
| [`docs/`](docs) | The server guide and the [development notes](docs/desarrollo.md) (in Spanish). |
| [`brand/`](brand) | The logo and the icons. |

## Support Aedo

Aedo is free. If you find it useful, you can [support it on GitHub Sponsors](https://github.com/sponsors/Ismatse6). To help with the code, read [how to contribute](CONTRIBUTING.md). If you find a security problem, [tell me in private](SECURITY.md).

## Licence

© 2026 ismatse6. Aedo is free software under the [AGPL 3.0](LICENSE) or any later version: you can use it, change it and share it. If you distribute your own version, or let others use it over a network, you must offer them its code under the same licence.

- **Narrators.** The fifteen voices are synthetic: they were made with Qwen3-TTS from written descriptions, without recording anyone. They have the same licence.
- **Application stores.** An [additional permission](LICENSE-EXCEPTIONS.md) lets Aedo be distributed through them, as long as its code stays available to everyone.
- **Name and logo.** The licence doesn't cover them. If you publish your own version, give it another name and another logo.
- **Projects by others.** The voice models, Qwen3-TTS and Kokoro, are Apache 2.0. [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp), which runs the first one, is MIT. The models that translate and recognise characters, Gemma 4 and Hy-MT3, are Apache 2.0, and [llama.cpp](https://github.com/ggml-org/llama.cpp), which runs them, is MIT. Kokoro also installs espeak-ng, which is GPL 3.0. The rest are in the app, under **Settings**, **About Aedo**, **Licences**.
