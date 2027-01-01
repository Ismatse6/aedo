# Set up your voice server

The server is a small program that stays on your computer. It receives a sentence, turns it into speech with your graphics card and sends it back to the app. It takes one command to install, and you don't need to know about computers.

Your documents are kept on your phone. Only the sentences you are about to hear travel to the computer, plus the page images if the document is a scan and, if you ask to translate a book or to give voices to its characters, its text.

## What you need

- A computer with Linux, Windows 10 or 11, or macOS.
- A dedicated graphics card if you want the most natural voices: NVIDIA, AMD or Intel Arc. Without one it uses the processor and a simpler engine. AMD and Intel should work, but they haven't been tested on real computers yet.
- Disk space: 3 GB for the largest engine and less than 1 GB for the smallest.

| Engine | For | Graphics memory | Disk | How it sounds |
| --- | --- | --- | --- | --- |
| Homero | A card with 6 GB or more | 4.4 GB | 2.7 GB | The most natural, with its own narrators |
| Hesíodo | A card with 4 GB or more | 3.1 GB | 1.6 GB | The same narrators, with less nuance |
| Kokoro | Any computer, even without a graphics card | None | 0.8 GB | Clear and very fast, less expressive |

You don't have to choose: the installer looks at your computer and suggests the best one that fits.

[Translating](#translate-a-book) and giving [a voice to each character](#a-voice-for-each-character) take other engines. They are optional, and you install them later from the app:

| Engine | What it is for | For | Graphics memory | Disk |
| --- | --- | --- | --- | --- |
| Hermes | Translates and recognises the characters | A card with 8 GB or more | 7.5 GB | 7.2 GB |
| Iris | Translates, less fluently | Any computer | 2.5 GB | 2.1 GB |

## Install it

### Linux and macOS

Open a terminal, paste this and press Enter. Don't use `sudo`.

```
curl -fsSL https://aedo.fyi/install.sh | sh
```

### Windows

Open the Start menu, type `PowerShell`, open it, paste this and press Enter. You don't need to run it as administrator.

```
irm https://aedo.fyi/install.ps1 | iex
```

### What the installer does

1. It downloads Python and the server into your user folder, without touching the rest of the system.
2. It looks at your graphics card and suggests an engine. Homero downloads about 2.5 GB. Then it makes it say a sentence: if your computer cannot run it, it installs a lighter one.
3. It starts the server and sets it to start with the computer. On Windows and Mac it starts when you sign in; on Linux, even before that.
4. It shows a QR code to link your phone.

## Link your phone

**On Android**, first install [the app](https://aedo.fyi/dl/aedo.apk). It keeps reading with the screen off and opens documents from other apps. Because it doesn't come from Google Play, your phone will ask for permission to install it.

1. Connect the phone to the same Wi-Fi as the computer.
2. Open the camera, point it at the QR code on the screen and tap the link.
3. On Android, tap **Open in the app** and confirm the server. On iPhone, Aedo opens in the browser, already connected.

The code works once and expires after 15 minutes. To link another device, ask for a new one:

```
aedo-server pair
```

You can also do it from a phone that is already linked: **Settings**, **Connection and devices**. That is also where you remove the ones you no longer use.

The first device you link will be the [administrator](#the-administrator), so begin with yours.

On the computer itself you don't need a code: open `http://localhost:7333` and press **Use this server**.

## Listen away from home

The server stays at home and you listen wherever you are. There are two ways.

### With Tailscale, the recommended one

Tailscale joins your devices in a private network. It is free for personal use, the address never changes and nobody else can get in.

1. Install [Tailscale](https://tailscale.com/download) on the computer and on the phone, and sign in with the same account on both.
2. On the computer, run:

```
aedo-server share tailscale
```

3. If it asks you to enable HTTPS, open the link it shows, accept, and run the command again.
4. It offers to **close the way in through the Wi-Fi**. If you already have linked phones, say no for now.
5. If the phone **was not linked**, scan the code it shows. If it **already was**, don't scan it, because it would appear twice: with the phone on your home Wi-Fi and Tailscale on, open Aedo and wait until it connects. That is how it learns the new address.
6. Turn off the Wi-Fi on the phone and check that Aedo stays connected. When it works on every phone, close the way in through the Wi-Fi with `aedo-server wifi off`. [Why it is a good idea](#security).

From then on, each phone needs Tailscale turned on, at home too. If one day it doesn't connect, turn it off and on again.

**For someone else's phone**, they don't need to sign in with your account. On the [Tailscale admin page](https://login.tailscale.com/admin/machines), open the menu of your computer, choose **Share** and send them the link. With their own account, they only see that computer and not the rest of your devices.

This secure address also lets you **install Aedo as an app on iPhone or on a computer**: in the browser menu, choose **Add to Home Screen**. Then it also works offline with whatever you have saved.

### With a tunnel, with nothing to install on the phone

```
aedo-server share tunnel
```

The server gets a public address from Cloudflare without creating an account. Only the devices you have linked can use it, but anyone on the internet can knock on that door. That is why it explains this and asks you to confirm. If you can, use Tailscale.

There is another drawback: **the address changes every time the server restarts**. The app learns the new one the next time it connects from home. If the computer restarts while you are away, you will have to wait until you are back.

To stop sharing it:

```
aedo-server share off
```

### Keep the computer awake

While you listen, the server stops the computer from going to sleep on its own. If you pause for more than five minutes, your system settings apply again. A sleeping computer can't answer, so to listen away from home **turn off automatic sleep**:

- **Windows**: **Settings**, **System**, **Power**. Under "Sleep", choose **Never**. The screen can still turn off.
- **Linux**: turn off automatic suspend in the power settings of your desktop.

After an hour with nobody listening, the engine frees the graphics card for games and other programs. It loads again when you open a document, which takes a few seconds. You can change that time, or keep it always loaded:

```
aedo-server idle 20
aedo-server idle off
```

## Security

No program is completely secure. Aedo reduces what an outsider can try, and what they would get if they found a flaw.

### The safest way to use it

1. Install it on **Linux**, with the automatic start the installer suggests.
2. Use [Tailscale](#with-tailscale-the-recommended-one) and close the way in through the Wi-Fi:

```
aedo-server share tailscale
aedo-server wifi off
```

3. Don't use the tunnel, and **don't open any port on your router**. Aedo doesn't need it.
4. Check the result with `aedo-server doctor`: the **Security** section tells you what is open and how to close it.

To let the Wi-Fi in again, run `aedo-server wifi on`.

### What Aedo does

- **On Linux, the server runs sealed.** It can't see your documents or your other programs, and it can only write in its own folder. The automatic start does this: if you start it by hand with `aedo-server start`, it is not sealed.
- **The key of each device doesn't travel over the network.** The phone signs each request with it, and the server proves it is yours. Another computer pretending to be it doesn't get the key.
- **It tells you about new devices.** When one is linked, the administrator sees in the app which one it is and who invited it, and can remove it right there.
- **It limits attempts.** Codes expire, work once and can't be guessed by trying. Through the tunnel, the limits are tighter.
- **It checks what it downloads.** The engines, their voices and the tunnel program are always one specific version, checked before release.

### Where it stops

- **On Windows and Mac the server is not sealed.** If someone found a flaw, they could read whatever your user can.
- **With the Wi-Fi open, the connection is not encrypted.** Someone already inside your network could see what you listen to and, if they are watching just as you link a phone, copy its key. With Tailscale they can't.
- **If you open the app in the browser over the Wi-Fi**, the page itself also arrives unencrypted. The Android app doesn't have that problem.
- **Whoever can use your computer or your phone** can use Aedo too.
- **Keys for other programs**, the ones from `aedo-server token`, do travel with each request. Use them on the same computer or over Tailscale.

If you lose a phone, remove it in **Settings**, **Connection and devices**, or with `aedo-server devices --remove CODE`. It stops getting in right away.

## Scanned documents and photos

If you add a scanned PDF or a photo of a page, your server recognises the text. The first time the administrator does it, what it needs is installed, about 500 MB. It can also be installed beforehand in **Settings**, **Voice engines**. After that it takes a few seconds per page. It uses the processor, so you don't need a graphics card.

For the best result, photograph the page straight on, with good light and no shadows. Handwriting is not recognised well.

## Free books

In **Add**, **Find free books** looks for classics on [Project Gutenberg](https://www.gutenberg.org), by title or author and in the language you choose. Tap one and it is added to your library, without the legal text that each file carries.

The Android app downloads them by itself. In a browser, your server brings them.

They are in the public domain in the United States. In other countries, those of authors who died more recently may still be under copyright: check before you download them.

## If the server is off

Aedo carries on with the voice of your phone or computer, from the same sentence, and goes back to your narrator when the server answers. You can choose that voice, or turn it off, in **Voice**, under **Backup voice**.

## Who uses the server

When you link the first device, Aedo asks who the server is for. If you were already using it, it asks when you update. You can change it later in **Settings**, **Who uses it**.

| Who for | What is shared | Who links devices |
| --- | --- | --- |
| **Personal** | The books that are uploaded and the notes that are opened, with anyone linked | Anyone |
| **Family** | The same, plus whatever each one wants to show of what they read | Anyone |
| **Anonymous** | Nothing. Everyone gets the voice, and doesn't see which other devices there are | Only the administrator |

### The administrator

Is the one who can install, activate and remove the engines, free the graphics card and pause the jobs, say who the server is for, who uploads books and how much space they can take, choose how its library looks, remove anyone's books or devices and, in a family, rename the others or remove them. The others listen with the active engine and choose among its voices.

**In a family, a person administers it.** The first one is whoever uses the device that was linked first, and they do it from all their devices. To let someone else do it too, tap their name in **Family** and, in their menu, press **Make administrator**. The permission stays with the person: if you give someone your old phone and they choose their own name, they administer nothing. Choosing your name doesn't work for anyone either until you confirm it.

**Other servers have no names**, so a device administers them: the first one that was linked and those you add in **Settings**, **Connection and devices**, **Devices**.

In the **Family** tab everyone sees who the administrator is.

**The computer itself always can**: open `http://localhost:7333` there. That is also how to get the permission back if you lose it. With a command, in a family what counts is the person who uses that device:

```
aedo-server devices
aedo-server devices --admin CODE
```

## The family

On a family server, every device asks **Who are you?** when it is linked, and also if it was already linked when the server became a family's. It needs an answer to go on. You choose your name from the list or add yourself. The **Family** tab brings everyone together, and tapping someone opens their profile.

**To begin with, nobody shows anything but their name.** After you say who you are, Aedo asks what you want to show. You can change it whenever you want in that tab, and each device has its own choice:

- **What I'm reading**: the title, how far you are and what day you opened it.
- **My books**: the list with title and author, and which are favourites or finished.

If someone's profile doesn't say what they are reading, they haven't turned it on from the device they read on.

You choose who sees a note as you write it: **Only me** or **The family**. **When you write a note** says which of the two comes marked. [More about notes](#notes-and-who-can-read-them).

Only books count. Your other documents are never shown. If there is a book you would rather keep to yourself, open its menu and press **Don't show to the family**. **See how they see you** opens your profile just as the others see it.

Whatever you turn off is deleted from the server. Nobody can turn it on for you, not even the administrator. Choosing someone else's name doesn't reveal anything of theirs that isn't already in sight either: their [private books](#books-only-you-see) stay hidden until they confirm it.

Everyone in the family trusts each other: there are no passwords, and anyone can tap a name that isn't theirs. With it they would see what they already see, and could sign notes. If you don't trust the people linked, make the server anonymous.

## Books for the whole household

The server can keep books for everyone who uses it. **Library** has two tabs: **My books**, those on your device, and one with the name of the server, those for everyone.

**To upload books**, open the server's tab and press **Upload books**. You can choose from those you already have or pick files on the device. It is also in the menu of each book. To upload everything you add, turn on **Upload too** in the **Add** window.

**To listen to one**, tap it. From then on it is also in your books. Each person has their own place, voice and favourites. Nobody sees those of the others, except what someone shows to [the family](#the-family). If you download the audio, it is downloaded only to your device.

A book that has just been uploaded appears on the others at once, with no need to close and reopen the app. Every linked device sees the uploaded books, except those that someone [uploads only for themselves](#books-only-you-see), and one can be removed by whoever uploaded it or by the [administrator](#the-administrator). Those uploaded with an earlier version, only by the administrator. Whoever has already opened it keeps it. On an anonymous server this tab doesn't appear. On the computer they take as much as the file or less: a novel is around 1 MB.

Together they can take 100 GB. The administrator sees how much they take and changes that limit in **Settings**, **Books on the server**, or with `aedo-server books --limit 250`. When the limit is reached no more get in, but none is deleted. Apart from that, at least 1 GB is always left free on the disk.

### Who uploads books

To begin with, anyone can upload as many as they want. The administrator changes it in **Settings**, **Books on the server**:

- **Who can upload books**: **Everyone** or **Whoever I choose**. When you choose, everyone starts turned on and you turn off whoever you want. Anyone who joins later can't upload until you turn them on.
- **Daily limit**: how many books each person can upload, or each device if the server isn't a family's. Also with `aedo-server books --day 5`, and `--day 0` removes it.

The day changes at midnight, by the clock of the server's computer. Removing a book doesn't give the upload back. Those that don't fit today wait and go up by themselves another day, with the app open. The administrator has no limit, and whoever can't upload doesn't see the buttons for it.

### Books only you see

On a family server, when you upload a book you choose who sees it: **Everyone** or **Only me**. With **Upload too** on, the choice applies to everything you add. You can change it later in the menu of the book, with **Let everyone see it** or **Keep it only for me**.

A private book appears on your devices with a padlock. The others don't know it exists: it isn't in their list or in your profile, and it has no open notes. If someone else uploads the same one, they aren't told it was already there. Whoever opened it while it was for everyone keeps their copy.

**A new device has to be confirmed.** The first one on which someone says who they are is taken at its word. If another one later chooses the same name, it doesn't see the private books until someone confirms it in the **Family** tab, from a device of theirs that is already confirmed or from one of the administrator. A yellow dot tells you there is something pending.

In **Settings**, **Books on the server**, the administrator sees how many private books there are, how much they take and whose they are, and can remove one if room is needed. The app doesn't say which ones they are. But the books aren't encrypted: whoever can open the files on the server's computer can read them.

### How it looks

In **Library**, the **How it looks** button is next to the filters. With it you choose how your books look: with covers, with small covers or as a list. Also how they are grouped (by author, genre, kind, decade, progress, tags or language) and sorted. There you can also hide **Continue listening** and the suggestions.

The server's library looks the same for everyone, and the administrator chooses it with that same button, in the server's tab. The others can change the order while they look.

## Notes, and who can read them

What you write in a book stays on your device and only you can see it, even if the book is one of those for the whole household. Nobody sees your bookmarks either.

If the book is on the server, each note has a switch, **Let others read it**. When you turn it on, that note is kept on the server with your name, and anyone who opens the same book from there can see it. When you turn it off, or delete the note, it is taken away.

On a family server you choose between **Only me** and **The family**, and the note is signed with your name in the family. Where they read it depends on the book:

| The book | Who can read the note |
| --- | --- |
| Is on the server | The family, inside the book and in your profile |
| Isn't, but you show **My books** | The family, in your profile |
| Isn't, and you don't show your books | Only you: there is nothing to choose |

Writing a note never uploads the book. If you upload it later, its notes for the family go with it. On an anonymous server there are no open notes.

The others are only on your device, unless you [sync several](#sync-your-devices). To keep those of a book, open its **Notes** and press **Export to Word**. To keep them all, make a [backup](#backup).

If you don't see the switch, [update the server](#update-and-uninstall).

## Sync your devices

Start a book on your phone and go on with it on your tablet. Where you are, the books you have finished, your bookmarks and your notes go from one of your devices to another through your server. Books and audio don't travel: add the book on each device, or [upload it to the server](#books-for-the-whole-household). Aedo knows it is the same one because its text is the same.

It is off until you turn it on, on each device:

1. On the first one, open **Settings**, **Syncing** and turn on **Sync this device**.
2. On the second one, do the same. If the server is personal, choose which one is yours.
3. Accept the second one from the first. On a family server, the devices already [confirmed](#the-family) as yours are synced.

- If you have read the same book in two places, the latest counts. Aedo tells you that you are going on from where you were on the other one, and you can go back to where you were.
- The notes and bookmarks of all of them are put together. What you delete on one is deleted on the others. What you delete on a device while syncing is off there comes back when you turn it on again.
- If you are offline, it catches up when the server is back.

**For this, the notes that only you read are also kept on the server, unencrypted.** Nobody else sees them in Aedo, but whoever can open the files of that computer could read them. When the last device stops syncing or is unlinked, they are deleted.

There is no syncing on an anonymous server.

## Backup

Your books, your notes and where you are live on your device. If you lose it or change it, they go with it, even if you use a server. To keep them safe, save a copy:

1. Open **Settings**, **Books and downloads** and press **Save a copy**. It is a single file, which goes to your downloads.
2. Take it somewhere else: another computer, a disk or your cloud.
3. To get it back, also on another device, press **Restore a copy** in the same place and choose the file.

The copy has the books with their cover and the original PDF, the notes, the bookmarks, the translations, the characters and the settings. It leaves out downloaded audio and the link to your server: on a new device, [link it](#link-your-phone) again.

Restoring it deletes nothing. Books you already have only get what they lack, and you go on from the latest place. Notes that you had deleted after making the copy come back. So do the ones others could read, but closed: open them again if you want to.

**The file is not encrypted.** Whoever opens it can read your notes and your books, private ones included.

## Translate a book

Open the book and press **Translate**, at the top. Choose the language and go on reading: the server translates ahead of you, and the voice changes to one of that language. The same button takes you back to the original, at the same sentence. Your notes and bookmarks are valid in both.

The first time, whoever runs the server has to install **Hermes** or **Iris** in **Settings**, **Voice engines**, under **Translation and characters**. With a card of 8 GB it is worth having both: Hermes translates better but does not fit next to the voice, and Iris does.

To download the audio of a translation, the whole book is translated first. A translation made by a computer has mistakes: if a sentence sounds odd, look at it in the original.

## A voice for each character

In a novel in Spanish, translated ones included, the server works out who says each thing, and each character speaks with a voice of their own. It takes **Hermes**.

1. With the book open, press the **masks**, next to the voice button, and then **Analyse characters**. A ring shows how it is going. You can close the app: the analysis goes on.
2. Once it knows the characters, it gives them voices. Change them right there, or turn off **Read with the voices of the characters** to go back to a single narrator.
3. Where it is not clear who is speaking there is a mark in the text. Tap it to correct it.

It is not always right: in our tests with 19th-century novels, it got almost nine out of ten speeches.

## What fits in the graphics card

In **Settings**, **Graphics card**, you see what takes its memory: the voice, the engine that translates, other programs and what is free. Also the jobs under way and how long they have left. Any linked device sees it, without the titles of others.

- **The voice is loaded only once**, even if several people are listening.
- **Hermes and Iris only take it while they work.** They leave when they finish or when you go back to the original.
- **Before starting**, the app tells you how much it will take and how long. The first times are a rough idea and get better with use.
- **If it does not fit**, you choose: take turns with the voice, wait until there is room or, to translate, use Iris.

The administrator can also **Free** the voice and **Pause jobs**: translations, analyses and downloads wait until they resume them, even if the server restarts. Whoever is listening does not notice.

## Audio for a trip

Normally you listen with a connection: the server reads as you go. For a plane or a road without coverage, download the audio first:

1. Open the book's menu and choose **Download audio**.
2. Choose some **hours** from where you are, some **chapters** or **all** of it.
3. Press **Download**. The server prepares the audio and Aedo saves it. In the Android app you can leave Aedo or turn the screen off. If you close it completely, the server carries on and you collect the audio when you open it again.

Once it says **Downloaded**, neither the server nor the connection is needed. The audio takes around 30 MB per hour. How long it takes depends on the graphics card and the engine: on a laptop with an RTX 4060, Homero prepares about two hours of audio every hour. Get it done the night before.

With the audio of the whole book downloaded, you can take it to another app. In the book's menu, choose **Export the audio** and the format:

- **M4B**: an audiobook with its chapters and its cover, for Apple Books and other audiobook apps. It is prepared on your device and takes a few minutes.
- **MP3**: any player opens it, and it is ready in a moment.

If Aedo says that your server is an earlier version, [update it](#update-and-uninstall): older servers only prepare audio while the app is open.

## A computer with both Linux and Windows

Each system needs its own server, because only one is running at a time. Install it on both and link the phone with each. The app finds the one that answers and switches on its own, with the same voice and the same place in the text.

## If something doesn't work

Always start here. This command checks the graphics card, the engines, the port and access from outside, and tells you what to do:

```
aedo-server doctor
```

### The phone doesn't connect

- Check that both are on the same Wi-Fi. Some guest networks don't let devices see each other.
- If you closed the way in through the Wi-Fi, the phone needs Tailscale turned on, at home too. If it already is, turn it off and on again. To open it again: `aedo-server wifi on`.
- If the app says the server is an earlier version, [update it](#update-and-uninstall).
- The most common cause is the computer's firewall. `aedo-server doctor` gives you the exact command to open the port. It is usually one of these:

```
sudo ufw allow 7333/tcp
```

```
sudo firewall-cmd --permanent --add-port=7333/tcp && sudo firewall-cmd --reload
```

On Windows, open PowerShell as administrator and paste:

```
New-NetFirewallRule -DisplayName "Aedo" -Direction Inbound -Protocol TCP -LocalPort 7333 -Action Allow -Profile Private,Domain
```

- If Windows has your network marked as public, change it to private in **Settings**, **Network & internet**.

### "aedo-server not found"

Close the terminal and open another: the command is added when it opens.

### The engine doesn't start

- Update the driver of the card and restart. On Linux, with an AMD or Intel card, check that `mesa-vulkan-drivers` is installed (`vulkan-radeon` or `vulkan-intel` on Arch).
- Close games and programs that use the graphics card. In the app, **Settings**, **Graphics card** shows what takes the memory.
- If Aedo is the one getting in the way of a game, open **Settings**, **Graphics card**, turn on **Pause jobs** and press **Free** next to the voice.
- Try Hesíodo or Kokoro, which need less.
- Each engine's log is in the folder that `aedo-server doctor` shows.

### The voice stops and starts

The server prepares several sentences ahead. If it still stops, the engine is too slow on that computer: activate a lighter one in **Settings**, **Voice engines**. You can also [download the audio](#audio-for-a-trip) before listening.

## All the commands

| Command | What it does |
| --- | --- |
| `aedo-server setup` | Installs the right engine, starts it and shows the QR code |
| `aedo-server pair` | Shows another code to link a device |
| `aedo-server status` | Tells whether it is running and at which addresses |
| `aedo-server doctor` | Looks for problems and suggests solutions |
| `aedo-server share` | Turns on access from outside: `tailscale`, `tunnel` or `off` |
| `aedo-server wifi` | Opens or closes the way in from the home network: `on` or `off` |
| `aedo-server update` | Installs the new version; with `--check`, only looks for one; with `--notices off`, stops the notices |
| `aedo-server engines` | Lists the engines |
| `aedo-server install kokoro` | Installs another engine: `qwen`, `qwen-small`, `kokoro`, `hermes` or `iris` |
| `aedo-server devices` | Lists the linked devices; with `--remove` and its code, removes one; with `--admin`, makes it an administrator, or no longer (in a family, the person who uses it) |
| `aedo-server books` | How much space the uploaded books take; with `--limit` and a number, the most in GB; with `--day`, how many each one can upload a day |
| `aedo-server use` | Who the server is for: `personal`, `family` or `anonymous` |
| `aedo-server token` | Creates a key to use the server from another program |
| `aedo-server service` | Automatic start: `install`, `uninstall`, `restart` or `stop` |
| `aedo-server idle` | Unused minutes before freeing the graphics card, or `off` |
| `aedo-server start` | Starts it by hand in this terminal |
| `aedo-server uninstall` | Deletes the engines, the settings, the devices and the uploaded books |

## Update and uninstall

When there is a new version of the server, the administrator sees a notice in the app. Nothing installs on its own. On the server's computer, run:

```
aedo-server update
```

If your version is older than 0.10.0 and doesn't know that command, run the install command again. Engines, uploaded books and linked devices are kept.

The Android app sends you a notification when there is a new version. Tap it and press **Update**: it installs over the old one and you lose nothing. The first time, your phone will ask you to let Aedo install apps. You can turn these notices off in **Settings**, **About Aedo**.

To remove everything:

```
aedo-server uninstall
uv tool uninstall aedo-server
```

## Use it from other programs

The server also understands the OpenAI speech API format, so other apps can use it. Create a key with `aedo-server token` and ask for the audio:

```
curl http://localhost:7333/v1/audio/speech \
  -H "Authorization: Bearer YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "qwen", "voice": "talia", "input": "Tell me, O Muse."}' \
  -o muse.mp3
```

The available formats are `mp3`, `wav`, `opus` and `flac`. The list of voices is at `/v1/audio/voices`.

It also works the other way round: if you already have an OpenAI-compatible server, such as Kokoro-FastAPI, LocalAI or Speaches, you can connect it to the app from **Connect a server**, under **Use another OpenAI-compatible server**.

## Privacy

- There are no accounts and no ads, and Aedo does not record what you read or what you do. We only count how many downloads and how many version checks arrive each day, without keeping whose they are.
- Documents and saved audio stay on your phone. The books you upload to your server can be seen by anyone linked to it, except those you upload only for yourself.
- Your notes stay on your device too. Only those you let others read go to the server and, if you turn on syncing, all of them, along with your bookmarks and where you are. You can have new ones start open to your family, and change it on each one.
- On a family server, what you read and the list of your books only reach the server if you turn it on yourself, on your device. When you turn it off, they are deleted.
- If you ask to translate a book or to give voices to its characters, its text goes to your server. It is kept in memory while it works, and never on the disk.
- Scanned pages and photos travel to your computer, which recognises their text and doesn't keep the image.
- The title, the author and sometimes the ISBN of your books are sent to [Open Library](https://openlibrary.org), a public catalogue, to find their year and genre, fetch their cover and suggest others in the language of the app. The text is never sent, and nothing about documents that aren't books. You can turn it off in **Settings**, **Books and downloads**.
- On Android, **Find books on this device** needs permission to see all your files. Aedo only opens PDFs and EPUBs, and only when you ask it to look. Without that permission, everything else works.
- The Android app checks this website once a day for a new version. It sends nothing about you or what you read.
- The server also checks this website once a day for a new version, sending nothing about you. Turn it off with `aedo-server update --notices off`.
- The server keeps neither the text nor the audio of what you hear, except the books that someone has uploaded, the open notes, whatever each one shows to their family and whatever they sync between their devices. The audio of a download waits on the computer only until the phone collects it, and three days at most.
- Each device has its own key, which doesn't travel over the network when it is used. You can revoke it whenever you want.
- The backup voice is the one in your phone or browser. Some of those voices work over the internet: the sentence then goes to whoever offers them, such as Google. Aedo picks the ones that work offline first.
- When you look for free books, what you write and the book you choose are sent to [Project Gutenberg](https://www.gutenberg.org/policy/privacy_policy.html). Only when you press **Search** or add one.
- When you add a link, your server visits that page. When you import a theme, the app downloads it from the address you paste, almost always on GitHub.
- When you install, your computer downloads the programs and the voices from GitHub, Hugging Face, PyPI, Astral and this website. After that, reading doesn't need the internet.
- This website is hosted on Cloudflare. As on any website, the host sees the internet address of whoever visits. Aedo sets no cookies and doesn't count visits.
- On your home network the connection is not encrypted. With Tailscale or the tunnel, it is. The tunnel goes through Cloudflare, which could see what passes along it. [More about security](#security).
