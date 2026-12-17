<div align="center">

<img src="public/icon-192.png" width="88" alt="tabstand" />

# tabstand

**A self-hosted, open-source e-music-stand**

Find → View → Turn → Manage → Shuffle, end to end

[简体中文](README.md) · **English**

![License](https://img.shields.io/badge/License-MIT-d97706)
![Next.js](https://img.shields.io/badge/Next.js-14-000000)
![React](https://img.shields.io/badge/React-18-149eca)
![Database](https://img.shields.io/badge/database-none-22c55e)
![PWA](https://img.shields.io/badge/PWA-ready-5a0fc8)

</div>

---

Playing guitar, every step around the tab is a hassle: searching tab sites is tedious, paper charts need a free hand, phone tabs cramp into a tiny screen, and the tabs you collect end up scattered everywhere. **tabstand** smooths out the whole pipeline — a self-hosted, open-source e-music-stand that covers **find → view → turn → manage → shuffle**, end to end, so your hands stay on the strings while you play.

Instrument-neutral by design; today it implements guitar (strumming / fingerstyle). **The tool is open source and distributable, the library stays private**: tabs are copyrighted scans and never enter git (`library/` is gitignored). Clone it, then build your own library through the in-app **Import** panel.

<div align="center">
  <img src="docs/images/01-home.png" width="800" alt="Library home" />
</div>

## ✨ End to end: find → view → turn → manage → shuffle

### 🔍 Find
Built-in search across common Chinese tab sites (jitashe / echangwang / jitabang / dapu / mianyangpiano / jitayuandi and more; yopu is available but off by default, see below): **free tabs download straight into the library; paid tabs you buy, then import as images**. Three entry points (search by title / paste URL / upload images) plus a manual fallback (open the source page → drag or Ctrl+V paste → reorder in preview). Match titles by pinyin / initials, or search by artist. Thumbnail cache proxy: search results show previews; slow sources time out at 5 s without blocking the rest.

**yopu.co is imported as data, not as images**: its chord sheets are structured (every chord records which syllable of the lyric it lands on), so the tool pulls the data and typesets the pages locally — chords sit exactly over their syllable, and a whole song is normally 2 pages, at most 3 (long songs scale down, and stop scaling before they stop being readable). GuitarPro / numbered-notation sheets can't be typeset and say so instead of importing blank.

It is **off by default** in search — a dashed chip in the source row that you switch on when you want it. What it returns is chords over lyrics: no tab staff, no written-out intro riff, which is a thinner thing than the scans the other sources give, and clutter in the result list when it isn't what you're after. **Pasting a URL is unaffected**: a `yopu.co/view/…` link imports at any time.

**jitashe (吉他社)'s online chord sheets take the same path**: paste a jitashe page that is an online chord sheet rather than scanned images, and it is pulled as data and typeset locally too; image tabs are scraped as before.

Search results are ranked against **the tabs actually chosen into the library** — exact title match, the original artist and a proper strumming sheet come first, so the top hit is usually the one you want. Imported tabs remember where they came from; "打开原页" in the sheet header takes you back to the source.

### 👀 View
Adaptive multi-column layout (auto / 1 / 2 / 3 columns, remembered per song) — **on a desktop, a song of up to three pages lays out on one screen, no page turns**. Switchable sheet brightness, easy on the eyes.

Locally typeset chord sheets (yopu / jitashe) carry **chord diagrams** across the top: the arranger's own fingering when the sheet defines one, otherwise a built-in shape table checked chord by chord against music theory. Each chord gets a tick where it lands, and section labels (intro / verse / chorus) are shaded so the chorus is easy to find.

Going back from a sheet **keeps your category / artist / search filters**; the list can switch to "🕒 最新" to sort by date added. It stays usable on a weak connection: thumbnails on the home page, sheet pages loaded in reading order, instant feedback on tap.

### 👇 Turn
rAF smooth **auto-scroll** with remembered speed; `keydown` paging works with **page-turner pedals** that act as a Bluetooth keyboard (`↑↓←→` / `PageUp/Down` / space) — turn pages mid-song without lifting your hands. Wake Lock keeps the screen on; installable as a standalone PWA.

**Finish a song, move on without going back to the list**: the sheet header has "next" and a 🎲 random next; Enter on a keyboard rolls the dice (the pedal's arrows / space are untouched). A phone in portrait has neither pedal nor keyboard, so **tap the top / bottom of the sheet to turn a screen**; on touch tablets the header buttons grow to finger size.

### 🎲 Shuffle
Can't decide what to play? **Mood pick** — filter by strumming / fingerstyle / all, hit "Random pick" and a song opens up. No repeats until the pool is exhausted.

### 🔭 Discover (optional)
Bored of the same songs? The library needs restocking. Hook up your **NetEase Cloud Music listening history** and pull out what's worth learning.

<div align="center">
  <img src="docs/images/07-discover.png" width="800" alt="Discover" />
</div>

The hard part isn't finding songs. It's that **play count measures time in your ears, not desire to perform** — hours of coding-background instrumental music outranks the song you'd actually pick up a guitar for. So, five filters:

- **Drops what you already own** — restocking is the whole point (including anything you've binned)
- **Drops what isn't guitar music** — solo piano, classical, electronic, DJ edits, white noise. No play count can make that call; genre can.
- **Drops what you can't sing** — see below
- **Matches what your library actually IS** — a library that's mostly strumming means vocal songs should outrank instrumentals. A fingerstyle player's library flips it automatically.
- **Grades artist affinity by count** — owning five tabs by one singer is not the same evidence as owning one instrumental. One hop further out, NetEase's similar-artist graph widens the net.

Then **at most two songs per artist**. A well-sorted list is not the same thing as a good menu: three tracks by one artist can each score legitimately well and still make the whole panel useless.

Every card states facts only: plays this week, how many by that artist you already own.

```bash
npm run netease:login    # scan a QR in your terminal, once; cookie lands in data/netease.json (0600 + gitignored)
npm run recommend        # fetch history → score → classify → write data/recommendations.json
```

All network work happens in that CLI; the page only reads the ranked JSON (the panel's 「🔄 刷新」 button just starts the same CLI). **It does not touch the tab sites.** An earlier version searched all six for every candidate to prove a sheet existed — hundreds of scrapes to answer a question that is almost always "yes", and a good way to get the IP blocked.

The recommendations are a cache: unrefreshed, they stay last month's. So there is a refresh button in the panel (the default way to do it), an OPTIONAL LaunchAgent in `deploy/` that runs it every Monday — not installed by default, since a refresh that meets new songs pays for classifying them — and **a written record of how every run ended** — a NetEase cookie expiring is a when, not an if, and when it happens the panel says "last refresh failed, go re-scan the QR" instead of quietly serving stale picks. The button also carries a badge counting suggestions you haven't seen yet: no interruption, but no longer dependent on you remembering to click.

#### Language: singing one isn't a matter of degree

A Japanese hit once ranked third — unsingable by this user. Play count, artist affinity and genre all scored it highly, because nothing was asking whether they could open their mouth and sing it.

The library had already answered: dozens of vocal sheets, not one in Japanese, barely any in English. So **language is read the same way 弹唱-vs-指弹 is** — the genre call already goes to a model, so it answers one more field, and the counting happens against your own library. The edges are deliberate:

- **Cantonese is not Mandarin** — singing one says nothing about the other
- **Fingerstyle is exempt** — nobody sings an instrumental (a fingerstyle arrangement of a Japanese song belongs there)
- **Only what's KNOWN unsingable is dropped**, never what merely wasn't checked — classification is best-effort, and one failed call shouldn't bury a batch of good songs
- **Too little evidence, no opinion** — under 8 labelled vocal sheets, or no language reaching 2, nothing is gated at all

Inference is only the DEFAULT. "I don't sing Japanese" is a fact about a person, not something to infer from counts — so the panel prints the active languages (with the evidence: "库里 2 首"), one click edits them, and what you state always beats what was inferred.

#### Saying no takes a reason

There used to be one button, 唱不上去, and it meant four different things: the key is too high, I don't speak that language, I don't like it, this isn't guitar music at all. All four did the same thing — bury the song, demote the artist — and only the first deserved it. Pressing it on a Japanese song taught the system to demote the artist — even though another of their songs sat in the same library as a fingerstyle sheet.

**A rejection is only worth collecting if it generalizes**, so each reason now generalizes where it belongs:

| You pick | It learns |
|---|---|
| 音太高 | Drop the song + damp the artist (evidence about range) |
| 不会这语言 | **Retires the whole language** — one click instead of one song at a time |
| 不是我的菜 | Drop the song, light dent on the artist (taste varies within one catalogue; range doesn't) |
| 不适合吉他 | **Corrects the classifier** — someone who has heard the song outranks a model that only read its title. Permanent, never re-asked. |
| 以后再说 | 90-day cooldown, nothing learned |

The last two change every future suggestion, so the panel says what changed — a list that quietly stops showing an entire language reads as a bug six weeks later.

#### The 想弹的歌 playlist: the one channel of stated intent

Every other signal is *inferred* from listening. This one you say out loud. Make a NetEase playlist, drop songs you want to learn into it, and name it in `data/netease.json`:

```json
{ "accounts": { "me": { "uid": "...", "cookie": "..." } },
  "intentPlaylists": ["想弹的歌"] }
```

Anything in it outranks everything else. Add a song while listening; it's at the top of the next refresh. Leave it unconfigured and the channel simply doesn't exist.

#### On using an LLM

Genre classification and the one-line song **description** ("Japanese fingerstyle, slow, lots of harmonics") go through OpenRouter, enabled only with `OPENROUTER_API_KEY`. Without it, ranking falls back to listening + artist signals and nothing else changes. Roughly $0.01 per full refresh; classifications are cached forever.

It deliberately does **not** ask whether a song sits in your vocal range. Across five models (qwen3-235b / deepseek-v4 / glm-4.7 / gemini-2.5-flash / gpt-5.6) that question scored 4–6 out of 8, and every single one rated a well-known ballad easy to sing when its chorus is a wall of falsetto. The same models scored 18/18 on genre and instrumentation. One is an acoustic fact, the other is common knowledge about well-known works — an order of magnitude apart in reliability, so only the latter is used.

### 🗂 Manage
**All-in-one library management**: reorder / delete pages, split into versions, move back to the main tab, edit artist / title / version name (inline editing); deletes go to a recycle bin. Songs with the same title but different artists are kept as separate entries; importing a duplicate title presents a three-way choice (new song / new version / overwrite). Zero database — `library/` is scanned into an index, change it and refresh.

### 👥 Roles (optional)
When one library is shared by two people (you and a bandmate / student / family member), each tab can carry a **role**: the list filters by role, and Shuffle only draws from the role you're browsing.

Showing other people's roles is **off by default** — someone else's collection is an occasional thing (a friend drops by), so the default view is always your **primary role**, with the role bar, the owner picker on import and the role hint on a sheet all absent. When a friend is over, hit 👥 **角色** at the right end of the category row: the role bar appears and remembers your last choice; 「收起」 puts it away and snaps back to the primary role. The switch lives in the browser (`localStorage: tabstand:roles`), so every new browser starts closed.

Roles are entirely opt-in: a single-person library has exactly one role, all role UI stays hidden, and it behaves as if the feature weren't there. To add a second role, type a new name into the **角色** field in the manage panel and hit enter — no configuration needed.

**Want to share your tabs with a friend?** Run a second, **read-only instance locked to one role** (`TABSTAND_GUEST=1` + `TABSTAND_GUEST_OWNER=<role>`): same code, same library, but import / edit / discover simply don't exist in that process, and other roles' tabs are a 404. Install, reverse proxy and the boundary smoke test are in [`deploy/README.md`](deploy/README.md).

> 📄 **Bonus**: a Python script builds bookmarked offline PDFs (sorted by pinyin / alphabet, blank pages inserted for two-page spreads) for printing / offline practice.

## 📸 Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/03-import-search.png" alt="Find" /><br/>
      <sub><b>🔍 Find</b> — search aggregates several tab sites; free tabs download directly, or paste a URL / upload images</sub>
    </td>
    <td width="50%">
      <img src="docs/images/02-viewer.png" alt="View" /><br/>
      <sub><b>👀 View</b> — adaptive multi-column, a whole song on one screen on desktop; "next / 🎲" in the header moves on without the list</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/06-chord-sheet.png" alt="Chord sheet" /><br/>
      <sub><b>🎼 Chord sheets</b> — yopu / jitashe typeset locally: chord diagrams on top, chords over their syllable, shaded section labels</sub>
    </td>
    <td width="50%">
      <img src="docs/images/05-mobile.png" alt="Turn" /><br/>
      <sub><b>👇 Turn</b> — tap the top / bottom of the sheet on a phone; auto-scroll + Bluetooth pedal, hands stay on the strings</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/images/08-mood.png" alt="Shuffle" /><br/>
      <sub><b>🎲 Shuffle</b> — can't decide? Draw a song, filtered by strumming / fingerstyle / all, no repeats</sub>
    </td>
    <td width="50%">
      <img src="docs/images/04-edit.png" alt="Manage" /><br/>
      <sub><b>🗂 Manage</b> — reorder / delete pages / split versions / edit artist; deletes go to a recycle bin</sub>
    </td>
  </tr>
</table>

## 🚀 Quick start

```bash
npm ci
npm run dev          # local dev, port 6060 (override with PORT env)
# open http://localhost:6060
```

Production:

```bash
npm run build && npm start
```

> From a phone or tablet on the same LAN / Tailscale, open `http://<your-ip>:6060` and use it as a stand.

When the library is empty, fill it from the **＋ Import** panel in the top-right. You can also grab tabs from the CLI:

```bash
npm run grab -- <url> --name <title> --category strumming|fingerstyle [--version <version-name>]
```

Chinese tab-site CDNs connect directly by default; set `GRAB_PROXY=http://127.0.0.1:7890` when you need a proxy (Node fetch via undici ProxyAgent).

### Optional config

It runs with zero config. To rename your **primary role** (defaults to 我 / "me", see [Roles](#-roles-optional)):

```bash
cp data/config.example.json data/config.json   # set defaultOwner to your own name
npm run scan                                   # rebuild the index to apply
```

Genre classification and song descriptions in [Discover](#-discover-optional) go through OpenRouter; put the key in `.env.local` (gitignored):

```bash
echo 'OPENROUTER_API_KEY=sk-or-v1-...' >> .env.local            # optional; no key, no classification
echo 'OPENROUTER_MODEL=google/gemini-2.5-flash' >> .env.local   # optional, swap the model
```

`data/config.json` is gitignored — the name is yours, the tool is everyone's. Changing it renames every tab that has no explicit owner, without touching a single file on disk.

## 📁 Directory layout

```
library/strumming/<title>/                   strumming tabs, images numbered 1.png 2.png… (gitignored)
library/fingerstyle/<title>/                 fingerstyle tabs, same shape
library/<category>/<title>/versions/<name>/  multiple versions of one song
library/<category>/<title>/meta.json         song-level metadata (artist / role, optional)
data/config.json                             per-install config (primary role name, optional, gitignored)
data/manifest.json                           scan-generated index (gitignored)
data/netease.json                            NetEase credentials for Discover (0600, gitignored)
data/recommendations.json                    cached recommendation data (gitignored)
data/reco-feedback.json                      your verdicts on suggestions (gitignored)
data/song-meta-cache.json                    genre classification cache (gitignored)
output/                                       generated PDFs (gitignored)
```

`library/` is entirely gitignored: the tool is public, the library is private.

> **Upgrading from an older version**: roles were added later and need no migration. Older tabs have no `owner` field in `meta.json`, so the scan files them under your primary role — not one byte on disk is rewritten. Just run `npm run build` (or `npm run scan`) once after upgrading to rebuild the index.

## 🛠 Tech stack

Next.js 14 (App Router) + Tailwind CSS + React 18, zero database. `scripts/scan.mjs` scans `library/` into an index; pages read from disk on request (`force-dynamic`), so changes show up on refresh. The grab core `scripts/lib/grab-core.mjs` is shared between the CLI and the web import API.

## 📄 Offline PDF

```bash
uv run --with PyPDF2,reportlab,tqdm,pypinyin,Pillow scripts/get_pdf.py strumming
uv run --with PyPDF2,reportlab,tqdm,pypinyin,Pillow scripts/get_pdf.py fingerstyle
```

English titles sort alphabetically, Chinese titles by pinyin; each image is scaled and centered on a letter page, odd-page songs get a blank page (so two-page spreads align), and bookmarks are added per song. `versions/` subdirectories are excluded.

## 🔒 Trust boundary ⚠️

This service has **no login / auth** — the network *is* the trust boundary: **only reach it over LAN / Tailscale, never port-forward or reverse-proxy it to the public internet**. Anyone who can hit the port can view, import, and write to your library.

- All write APIs (`/api/library`, `/api/import/*`) pass a same-origin guard (cross-site requests get 403)
- The import endpoint has SSRF protection: `/api/import/url` refuses internal / loopback / link-local / cloud-metadata addresses, allowing only public http(s)
- Uploads are magic-byte validated and size-capped; staging has a TTL sweep

If you ever expose it publicly, put an auth layer in front first. If all you want is to let people read your tabs, use the [read-only guest instance](#-roles-optional) instead of exposing the full one.

## 🚢 Deploy

On macOS you can run a boot-start local background service via launchd; materials in [`deploy/`](deploy/). On other platforms just `npm run build && npm start`.

## 📄 License

[MIT](LICENSE). Only the tool code is open source; library contents are your own and remain the property of their respective rights holders — **do not distribute copyrighted tabs**.
