# Cortex

**A music player for your own Navidrome or Jellyfin server. Tap a song and it plays, followed by songs that fit.**

![Keep it at home. Home network or VPN only. Never open to the internet. Use it at your own risk, there is no guarantee.](docs/safety.svg)

<p align="center"><img src="docs/logo.png" width="140" alt="The Cortex logo: a white C with a play button in it, on purple"></p>

![Four phone screens: Home with Your Mix and playlists, the player, the lyrics, and search. The music is made up](docs/guide/hero.jpg)

[**Download the Android app**](https://github.com/AskewMisins/cortex/releases/latest) · [What you need](#what-you-need) · [Set it up](#set-it-up) · [How to use it](#how-to-use-it) · [How it works](#how-it-works)

> [!WARNING]
> **Keep Cortex at home.** It's a self-hosted app for you and your family. Use it on your home network, or from outside through a VPN like Tailscale or WireGuard. Don't open it to the internet, where anyone can reach the login page. If you do that anyway, it's at your own risk, and nobody can promise that it's safe.

## Why I made it

I keep my music on my own server. I tried every app I could find for it, and they all do the same thing: **albums first, songs last.**

- You tap a song on the home screen, and it opens the album. Even an album with one song on it.
- You search for a song, tap it, and the rest of the search results play after it.
- "Random mix" is half one artist.

I don't listen by album. I want to tap a song, hear it, and then hear more songs like it. Like the big streaming apps do, but with my own music.

I didn't find an app that did that, so I made one.

## Yes, it's made with AI

I'm not a programmer and I didn't write a single line of this. I decided what it should do, tested it every day on my own phone, and sent it back every time it was wrong. [Claude](https://claude.com/claude-code) wrote the code.

If that bothers you, that's fine. Make your own. This one is free.

## What you get

- **Tap a song, it plays.** No album page in between. After it comes a radio of songs that fit.
- **Like and dislike that mean something.** Dislike a song and it never plays again. Dislike an artist three times without liking any of their songs, and they leave your radio. Dislike someone's pop songs but like their country songs, and only the pop songs go.
- **Your Mix:** 100 songs you haven't said no to, with at most a few per artist.
- **Mixes:** Gym, Chill, Driving, Party and Focus, made from your own music.
- **Search songs first.** Artists and albums are there, folded away underneath.
- **Search by lyrics.** Type a line you remember and it finds the song.
- **Lyrics** that follow the song, when your server has them.
- **Liked Songs** as a real playlist, and your own playlists.
- **Pick your sound quality:** the original file, medium or low. One choice for listening, another for downloads.
- **Downloads** for offline, in a folder you pick. Songs you like, and songs you've listened to 75% of, download by themselves. You can turn both off.
- **Even out volume**, crossfade, gapless playback, a sleep timer and song speed.
- **Podcasts** in their own tab, from MP3 files you put on your server (Navidrome only for now). [How to add them](#6-podcasts).
- **Android Auto** and a home-screen widget.
- **Several servers at once.** Your server and a friend's, together in one app (turn it on with `ADD_SERVERS=on`).
- **Your year:** what you played most, and which generation your music taste belongs to.

## What you need

**Cortex is two parts:** the app on your phone, and a small server program that runs in Docker next to your music server. You need both. The app doesn't work alone.

1. **A music server:** [Navidrome](https://www.navidrome.org/) (or another Subsonic server) or [Jellyfin](https://jellyfin.org/).
2. **A computer that is always on** with [Docker](https://docs.docker.com/get-docker/), to run the Cortex server. The same machine as your music server is fine.
3. **An Android phone** for the app, or any browser.

**Navidrome works best.** It knows which artists are similar, so the radio is good from the first song. **On Jellyfin the radio takes longer to get good.** It learns from your likes, your playlists and what you play, so give it some days.

### Why there's a Cortex server at all

The app doesn't talk to your music server directly. It talks to the small Cortex server, and the Cortex server talks to your music server.

The Cortex server is what remembers your likes, builds the radio and the mixes, measures loudness and collects lyrics for search. It's one small container with a database file. It uses about 100 MB of memory.

## Set it up

### 1. Start the Cortex server

On the computer with Docker:

```sh
git clone https://github.com/AskewMisins/cortex.git
cd cortex
cp .env.example .env
mkdir data
```

Open `.env` and set your music server's address:

```sh
MUSIC_SERVER_URL=http://host.docker.internal:4533
```

**Always fill this in.** Then only people with an account on your own music server can log in.

That address means "a server on this same machine, port 4533". If your music server is on another machine, use its address instead, for example `http://192.168.1.20:4533`. Jellyfin usually uses port 8096.

Then start it:

```sh
docker compose up -d --build
```

The first start takes a few minutes, because it builds the app.

<img src="docs/guide/1-env.jpg" width="600" alt="The .env file with three numbered outlines">

1. **MUSIC_SERVER_URL** is the only line you need.
2. **ONLINE_LYRICS** gets lyrics your server doesn't have from lrclib.net. It's off until you turn it on. [What it sends](#does-it-send-anything-anywhere).
3. **MUSIC_DIR** is optional. If you also give Cortex your music folder (read-only, see `docker-compose.yml`), it can measure each song's loudness. That turns on **Even out volume** and makes the Chill, Gym and Party mixes pick songs by how calm or loud they really are.

### 2. Open it

In a browser, go to `http://<the computer's address>:4570` and log in with your music server's username and password. Cortex doesn't have its own accounts.

### 3. The Android app

1. On your phone, open [the latest version](https://github.com/AskewMisins/cortex/releases/latest) and download the `.apk` file.
2. Open it. Android asks if you allow apps from your browser. That's normal for apps outside the Play Store.
3. Open Cortex and type your **Cortex server's** address (port 4570, not your music server's), then your username and password.

<img src="docs/guide/2-login.jpg" width="300" alt="The app's login screen with three numbered outlines">

1. **Cortex server:** where you run the Cortex server, for example `http://192.168.1.20:4570`.
2. **Use another music server:** only if your Cortex server lets you log in with more than one.
3. Your **music server's** username and password. Cortex uses the password once to log in, and never stores it.

It needs Android 8 or newer.

### Away from home

Cortex is made for your **home network**. To use it outside, use a VPN to your home, like [Tailscale](https://tailscale.com/) or [WireGuard](https://www.wireguard.com/). Then the address in the app is your server's VPN address.

Don't put it on the open internet. [Here's why](#is-it-safe-on-the-internet).

### Android Auto

Cortex isn't in the Play Store, so Android Auto hides it at first:

1. Open the Android Auto settings on your phone.
2. Tap the version number at the bottom 10 times. That turns on developer settings.
3. In the developer settings (⋮ menu), turn on **Unknown sources**.

## How to use it

The music in these pictures is made-up music. The numbers belong to the red outlines.

### 1. Home

<img src="docs/guide/3-home.jpg" width="300" alt="Home with seven numbered outlines">

1. **Your Mix:** 100 songs, shuffled, with only a few per artist.
2. **Liked Songs.** Below them, **Your year** shows what you played most.
3. **Mixes:** Gym, Chill, Driving, Party, Focus. A mix shows up once your library has enough songs for it.
4. **Your playlists.** Tap the title to see all of them and change their order.
5. **Suggested:** six songs you might like.
6. **Recently played:** the last six songs.
7. **Search** sits in the middle of the bottom bar, where your thumb is.

### 2. Search

<img src="docs/guide/4-search.jpg" width="300" alt="Search results with three numbered outlines">

1. **Songs** come first. Tap one and it plays, followed by a radio. The other results don't get queued.
2. **From the lyrics:** songs that have the words you typed in them.
3. **Artists and albums** are folded away underneath.

### 3. The player

<img src="docs/guide/5-player.jpg" width="300" alt="The player with six numbered outlines">

1. **Like** gives you more like it. **Dislike** means never again.
2. **Save to playlist.**
3. **Shuffle.**
4. **Repeat:** the queue, this one song, or off.
5. **Lyrics.**
6. **The queue.** Drag the handle to move a song, swipe to take it out.

Swipe a song in any list to put it next in the queue.

### 4. Settings

<img src="docs/guide/6-settings.jpg" width="300" alt="Settings with three numbered outlines">

1. **Playback & sound:** streaming quality, crossfade, gapless, even out volume.
2. **Theme:** the colours.
3. **Servers:** turn one off, choose which one comes first, or add a friend's server (if `ADD_SERVERS=on`).

In the Android app there's also **Downloads**, explained here:

### 5. Sound quality and downloads

<img src="docs/guide/7-quality.jpg" width="620" alt="Two settings screens: streaming quality, and downloads, with five numbered outlines">

1. **Streaming quality** (Settings → Playback & sound). **High** is the original file. **Medium** uses about half the data, **Low** about a third. Your music server makes the smaller version while you listen, your files stay as they are.
2. **Download quality** (Settings → Downloads) is a separate choice. You can stream in Low and download in High, for example.
3. **Liked songs** download by themselves. Take the like away, and the download goes too.
4. **Songs you listen to stay on your phone.** While a song plays, Cortex already loads the next one, so it starts right away. Once you've heard 75% of a song, Cortex downloads it. The next time it plays from your phone and uses no data.
5. **On Wi-Fi only:** the automatic downloads wait for Wi-Fi, so they don't eat your mobile data.

Downloads are in the Android app only, and start once you've picked a folder. At the bottom you set how much space they may use. When it's full, the songs from number 4 you haven't played for the longest go first. Don't want automatic downloads? Turn off 3 and 4.

### 6. Podcasts

<img src="docs/guide/6-podcasts.jpg" width="620" alt="The podcast tab and a show with its episodes, with seven numbered outlines. The shows are made up">

1. **Podcasts** have their own tab. They never end up in your radio, mixes or music search.
2. **A show.** Tap it to see its episodes, newest first.
3. **Downloaded** episodes, for when you're offline.
4. **Play latest**, or **Continue** where you stopped.
5. **Half heard:** the line shows how far you got, and Cortex remembers the spot.
6. **Heard** episodes turn grey.
7. **The menu:** download the episode, add it to the queue, or mark it as played.

**Podcasts are set up for MP3 files.** Cortex doesn't follow podcasts or fetch new episodes. You download the episodes yourself and put them on your server:

1. Make a folder for your podcasts, next to your music folder and not inside it. Give every show its own folder with its MP3 files.
2. In Navidrome, add that folder as a second library and call it **Podcasts**. Cortex looks for that name.
3. Check the tags in the files: **album** is the name of the show, and **genre** is **Podcast**. The genre is what keeps episodes apart from your music everywhere.

Episodes only download when you tap Download yourself, because they're long.

### 7. Something goes wrong?

![The bottom of Settings, and the page Report a problem, with four numbered outlines](docs/guide/8-report.jpg)

1. **Your version.** Tap it to see on GitHub if there's a new one. The app never looks by itself.
2. **Report a problem** shows a text with what went wrong. If Cortex crashed, it asks once if you want to see it.
3. **Read it first. I can't see it unless you send it to me.**
4. **Copy** it, and paste it in a [bug report](https://github.com/AskewMisins/cortex/issues/new).

**In the report:** the versions, your phone model, memory and storage, Wi-Fi or mobile data, errors, and the last things the app did. **Not in it:** your name, passwords, server addresses, songs, playlists or what you searched for. The list stays on your phone and forgets everything after 7 days.

Bug reports on GitHub are public. Did you find a security problem? Use the [private form](https://github.com/AskewMisins/cortex/security/advisories/new) instead. Want credit for finding a bug? Say so, and your name goes in the list of changes.

## How it works

![Drawing: your phone talks to the Cortex server at home, and the Cortex server talks to your Navidrome or Jellyfin. Likes, history and the radio stay on your machines](docs/guide/how-it-works.svg)

### It learns what you like

Cortex has a built-in algorithm that learns from what you do with the songs on your own server. There's no big crowd of listeners to learn from, like the streaming apps have. So it uses you.

| You do this | What happens |
|---|---|
| **Like** a song | It comes up more. Other songs by the same artist come up a little more, songs by that artist in the same genre more, and songs from the same album most. |
| **Dislike** a song | That song never plays again in the radio, mixes or suggestions. The artist, the artist in that genre, and that album come up less. |
| **Dislike 3 songs by one artist** and like none | That artist leaves your radio and mixes. One like brings them back. |
| **Skip** a song | It comes up a little less, for 30 days. In a mix, skipping an artist pushes them down **in that mix only**. |
| **Play** a song | Cortex remembers what you played after it, and uses that for the radio next time. |

So if you dislike an artist's pop songs but like their country songs, only the pop goes down.

Genres as a whole aren't pushed down by a dislike. The radio stays close to the genre of **the song you started it from**, and every new batch asks for songs like that one, so it doesn't drift into something else.

**Give it a day or two of normal listening.** That's my guess from using it, not a promise. It gets better the more you like and dislike.

**Where it's kept:** likes are stars on your music server, so other apps see them too. Dislikes, skips and what you played are in the Cortex server's `data` folder. Nothing leaves your machines.

### What else it uses

- **Your music server:** genres, years and similar artists (Navidrome knows these, Jellyfin doesn't).
- **Your playlists:** songs that share a playlist with the song you started from.
- **The sound:** how loud or calm each song is, if you gave it your music folder.

Christmas songs stay out of the radio and mixes, except in December's Christmas mix or when you pick one yourself.

### Tags matter

The radio is only as good as your genre tags. If half your songs say "Pop", half your radio will be pop. `tools/tag-genres.mjs` can fill in missing genres for MP3 files from Deezer and MusicBrainz. **It writes to your music files**, so run it on a copy first, and read the top of the file before you use it.

## Does it send anything anywhere?

- **The app talks only to your Cortex server.** No accounts, no ads, no tracking, no analytics.
- **Android's built-in web view is told to stay quiet too:** no Safe Browsing lookups and no usage reports to Google. I checked on a test phone that the app connects to nothing but the Cortex server.
- **The Cortex server talks only to your music servers.** With one exception, which is off until you turn it on:
- **ONLINE_LYRICS=on:** for songs your server has no lyrics for, the Cortex server asks lrclib.net. It sends the song's **artist, title and length**. Nothing about you or your account.
- **Your password** goes to your music server once, at login. Cortex keeps the login token your music server gives back, not the password.
- **Updates don't happen by themselves.** The app never downloads code. New versions only come from this GitHub page (and later from F-Droid), and you install them yourself. Nothing is sent to me, and nothing comes from a server of mine.

## Who owns what

- **Your music, likes and history are yours.** They live on your own machines: the music on your music server, everything else in the `data` folder of the Cortex server. Back that folder up.
- **Each person has their own likes and radio.** Everyone logs in with their own music server account.
- **I don't get anything.** No data, no money, no account. I can't see that you use it.

## Is it safe on the internet?

No. Use it at home or through a VPN.

What it does to protect itself:

- With `MUSIC_SERVER_URL` set, **you can only log in with your own music server.** Strangers can't make it connect to other addresses.
- **10 wrong passwords from one address, and that address waits 15 minutes.**
- Song ids are checked before they go to your music server.
- **Only pictures and sound pass through.** If a music server sends anything else, like a web page, Cortex refuses it.
- **Only the Cortex server's own user can read its data folder**, because the login tokens for your music server are in there.
- **Logins are matched by server address and user name only**, so another server can't pretend to be yours.

What it doesn't do:

- **It has no HTTPS by itself.** Passwords travel in plain text between the app and the Cortex server. At home or through a VPN that stays inside your own network; on the internet it doesn't.
- **With `ADD_SERVERS=on`, logged-in users can add other servers**, and then the Cortex server connects to that address for them. It's off by default.
- **A login only ends after a year without use,** or when you log out.
- **No one has checked its security** except me and the AI that wrote it.

## What isn't tested

- **This public version** was cleaned up from my own and is new, so it has had less testing than the app I use.
- **Jellyfin** has had much less use than Navidrome.
- **Android Auto** hasn't been tested in a real car yet.
- **More than two people** on one Cortex server.
- **Other phones than mine.**
- **iPhone:** not at all. The web version might work in Safari. There's no iPhone app.

## What's new

**1.1:** "Report a problem", your version with a link to new ones, and two security fixes. See [the list of changes](CHANGELOG.md).

**1.0** (2026) is the first public version. It's the app I use every day, cleaned up so it works without my server. This cleaned-up version is new, so it has had less testing.

## What's coming

This project isn't abandoned. I use it every day, and this is what's next.

- **F-Droid**, so you can install and update it from there.
- **Podcasts on Jellyfin.** Today they only work with Navidrome, as MP3 files.
- **Testing Android Auto in a real car.**
- **A Docker image you can download**, so you don't have to build it yourself.

## Can I help?

**Ideas and bug reports: yes, please.** [Open an issue](https://github.com/AskewMisins/cortex/issues) and tell me what you miss or what went wrong.

**Code: not for now.** This program logs in to your music server and plays on your phone. I don't want to answer for something a stranger hid in it, so I don't take code from others. That's no judgement about you. It just means I know where every change comes from.

**Want to do it your own way?** Go ahead. Make your own copy, change it and share it. The license allows all of that.

## For programmers

| Part | What it is |
|---|---|
| `server/` | The Cortex server. Node 24, no npm packages, SQLite (`node:sqlite`) |
| `server/brain.js` | Radio, Your Mix, mixes, suggestions, likes and dislikes |
| `server/library.js`, `server/backends/` | Navidrome/Subsonic and Jellyfin, several at once |
| `server/loudness.js` | Loudness with ffmpeg (EBU R128), for even volume and the energy of the mixes |
| `server/lyricsindex.js` | The search-by-lyrics index (SQLite FTS5) |
| `web/src/` | The app: React and Vite |
| `web/android/` | The Android app around it: Capacitor, plus Java for background playback, downloads, Android Auto and the widget |
| `tools/` | The genre tagger |

- **Run the server without Docker:** `node --disable-warning=ExperimentalWarning server/index.js` (needs Node 24 and ffmpeg). Settings come from the environment, see `.env.example`.
- **Tests:** `node --test tests/` (Node 24, no packages). They start the server next to pretend music servers and try the attacks it must withstand.
- **Web app:** `cd web && npm ci && npm run build`. `npm run dev` for a dev server.
- **Android:** `cd web && npm run android`, then `cd android && ./gradlew assembleRelease`. Put your own signing key's details in `web/android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Without it, the release APK is unsigned.
- **The app's id is `io.github.askewmisins.cortex`.**

## Free to use

Take it, change it, build on it. MIT licence, see `LICENSE`. It comes without any guarantee.

### What it's built with

The exact versions are locked in `web/package-lock.json`, `tools/package-lock.json` and the Gradle files.

**In the app**

| Package | Version | Licence |
|---|---|---|
| [React](https://react.dev/), react-dom | 19.3.1 | MIT |
| [Capacitor](https://capacitorjs.com/) core, android | 9.2.0 | MIT |
| Capacitor app, status-bar | 9.0.2 | MIT |
| scheduler, tslib (pulled in by React and Capacitor) | locked | MIT, 0BSD |
| AndroidX appcompat 1.8.0, coordinatorlayout 1.3.0, core-splashscreen 1.2.0, media 1.7.1, documentfile 1.1.0 | | Apache 2.0 |

**To build it**

| Package | Version | Licence |
|---|---|---|
| [Vite](https://vite.dev/) | 8.4.4 | MIT |
| @vitejs/plugin-react | 6.3.1 | MIT |
| @capacitor/cli | 9.2.0 | MIT |
| Android Gradle plugin, Gradle | 9.4.1, 9.8.2 | Apache 2.0 |

These bring 130 smaller packages along. All are free software (MIT, ISC, BSD, Apache 2.0, MPL 2.0, BlueOak, Unlicense), and none of them end up in the app.

**On the server**

| Part | Licence |
|---|---|
| [Node.js](https://nodejs.org/) 24 (`node:24-alpine`), no npm packages | MIT |
| [ffmpeg](https://ffmpeg.org/) from Alpine, for measuring loudness. Runs on the server only, not in the app | LGPL/GPL |

**Genre tagger (`tools/`, optional):** node-id3 0.2.9, iconv-lite 0.6.2, safer-buffer 2.1.2, all MIT.

### Music in the pictures

The artists, songs, podcasts, covers and lyrics in the pictures are made up for this page, and the sound was generated by a computer. Any likeness to real artists is by chance.

<p align="center"><img src="docs/logo.png" width="48" alt="Cortex"></p>
