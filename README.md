# MD Web Clipper

**English** · [Русский](README.ru.md)

[![Release](https://img.shields.io/github/v/release/lmoroz/md-web-clipper)](https://github.com/lmoroz/md-web-clipper/releases/latest)
[![License: MIT](https://img.shields.io/github/license/lmoroz/md-web-clipper)](LICENSE)

A browser extension for Chrome, Edge, Brave and Firefox that saves the readable part of a web page as a clean Markdown file, with its images downloaded next to it.

You get a self-contained result: `Page title.md` plus a `Page title_files/` folder, linked by relative paths.
It keeps working when the original page changes or disappears, and it opens as is in Obsidian, VS Code, Typora or any other Markdown editor.

Content extraction is powered by [Defuddle](https://github.com/kepano/defuddle).

> The popup UI is currently in Russian.
> Button labels are in English, and the workflow is the same three buttons described below.

## Features

- **Clean Markdown.** No frontmatter or properties block to delete by hand.
- **Local images.** Images go into `<name>_files/` next to the `.md` file, with relative links. You can turn this off in the popup.
- **Save straight to a folder.** Pick a folder once, and every next page is one click away. No detour through Downloads.
- **Video and audio.** Media from the page can be saved too. Files are streamed to disk with progress, so large videos never sit in memory.
- **Copy to clipboard.** Copies the Markdown with absolute URLs, ready to paste anywhere.
- **Preview before saving.** Both the file name and the Markdown are editable in the popup.
- **No over-escaping.** `### 4. Header` and `story_book` stay as written.
- **Page title as H1.** The title always becomes the first heading of the document.
- **Hard pages handled.** Jira issues keep their description, comments, attachments and mentions. Yandex Wiki and Yandex Tracker keep complex tables, anchor links, comment authors and dates, and private image attachments.
- **Update notices.** The popup tells you when a new release is out and shows what changed.

## Install in Chrome, Edge or Brave

1. Download `md-web-clipper-chrome-vX.Y.Z.zip` from [Releases](https://github.com/lmoroz/md-web-clipper/releases) and unpack it into a permanent folder. The browser loads the extension from there, so do not delete or move it.
2. Open `chrome://extensions` (`edge://extensions` in Edge).
3. Turn on **Developer mode** in the top right corner.
4. Click **Load unpacked** and select the unpacked folder.

To update, unpack the new zip over the same folder and click ⟳ on the extension card in `chrome://extensions`.

## Install in Firefox

Firefox does not allow permanent installation of unsigned extensions, so there are two options.

**Temporary, any Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and select `md-web-clipper-firefox-vX.Y.Z.zip` without unpacking it.
The extension stays until the browser restarts.

**Permanent, Firefox Developer Edition, Nightly or ESR:**

1. Set `xpinstall.signatures.required` to `false` in `about:config`.
2. Rename the zip to `.xpi` and open it in Firefox via `about:addons` → gear icon → **Install Add-on From File…**.

Firefox has no File System Access API, so files are saved to the Downloads folder as `Name.md` plus `Name_files/`.

## Usage

Open a page and click the extension icon.
The popup shows an editable file name, an editable Markdown preview, an image download checkbox and the save buttons.

- **Save to folder…** opens a small window that asks for a folder and writes `Name.md` and `Name_files/img-01.png…` there in one go. After the first save this button reads **Save to another folder** and lets you change the folder.
- **Save to «folder»** appears once a folder is remembered and saves straight into it. After a browser restart Chrome needs one more click to grant access again.
- **Copy to clipboard** copies the Markdown with absolute links to images and videos.

When the page has video or audio, a checkbox with the file count and total size appears.
Saved media files become relative links in the Markdown, and anything that was not saved keeps its original URL.
HLS and DASH streams (`.m3u8`, `blob:`) cannot be saved and stay as links.

Where folder selection is unavailable, such as Firefox or Brave with strict settings, files go to Downloads automatically.

## Privacy

The extension gets access only to the active tab and only after you click its icon (`activeTab`).
It sends nothing to third-party servers.
There are two kinds of network requests:

- images and media are downloaded from the URLs the page itself links to;
- the GitHub Releases API is checked at most once every 6 hours to show available updates.

There is no analytics or telemetry.
The remembered folder is stored locally in IndexedDB, and settings live in the extension's `localStorage`.

## Build from source

```bash
npm install
npm run build      # esbuild → dist/ (Chrome) and dist-firefox/ (Firefox)
npm run package    # + release/md-web-clipper-{chrome,firefox}-vX.Y.Z.zip
```

The version comes from `package.json` and is injected into both manifests at build time.
The Firefox build differs only by the `browser_specific_settings.gecko` block in its manifest.

Source layout:

- `src/content.js`: extraction and conversion, injected into the page;
- `src/popup.js`: popup buttons and image downloads;
- `src/save.js`: the save window and streamed media downloads;
- `src/links.js`: link rewriting;
- `src/manifest.json`: the MV3 manifest.

`defuddle/full` is a prebuilt bundle with Turndown inside, so extra escaping is removed by post-processing the Markdown (`fixEscaping` in `content.js`) without touching code blocks.

## License

[MIT](LICENSE).
