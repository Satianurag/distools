# Chrome Web Store submission notes

## Privacy policy URL (required)

After GitHub Pages is enabled:

**https://satianurag.github.io/distools/privacy-policy.html**

Paste this in the Chrome Web Store dashboard → Privacy → Privacy policy URL.

## Short description (132 chars max)

Export Discord channels, DMs, threads & servers to HTML/JSON/TXT/CSV on your disk — using your own session. Local only.

## Detailed description

Distools exports Discord conversations you can access with your logged-in account to files on your own computer.

**What you can do**
- Export the current channel in one click (HTML, JSON, TXT, or CSV).
- Download attachments into a `files/` folder next to the transcript.
- Export a whole server: pick channels, include threads, resume interrupted exports.
- List and export DMs.
- Convert Discord's official Data Package (Settings → Privacy → Request Data) without logging in.

**Privacy**
- Processing happens locally in your browser.
- No Distools backend servers.
- Session data is used only after you accept the in-product notice.
- [Privacy policy](https://satianurag.github.io/distools/privacy-policy.html)

**Not affiliated with Discord Inc.** Discord's Terms restrict automating user accounts. Use at your own risk.

## Permission justifications (for dashboard)

| Permission | Why |
|------------|-----|
| `webRequest` | After consent, passively read the `authorization` header on `discord.com/api/*` requests the official web client already sends, to authenticate export API calls. No other request data is collected. |
| `storage` | Store data-use consent and user export defaults on device. |
| `sidePanel` | Main UI while user is on discord.com. |
| `https://discord.com/*` | Call Discord REST API for channels/DMs/servers the user exports. |
| `https://cdn.discordapp.com/*`, `https://media.discordapp.net/*` | Download attachment files the user opts into. |

## Reviewer notes (paste in “Notes for reviewer”)

1. Open https://discord.com and log in.
2. Open any text channel.
3. Click the Distools extension icon → side panel opens.
4. Accept the data-use notice (checkbox + Continue).
5. Click **Export this channel** → export tab opens → **Choose folder & start** → pick a folder → export runs; keep tab open until Done.
6. Consent is required before any session header is captured (`webRequest` listener registers only after consent).
7. Privacy policy: https://satianurag.github.io/distools/privacy-policy.html

## Assets still needed manually

- Screenshots: 1280×800 (side panel, export progress, sample HTML export).
- Optional promo tile: 440×280.
- Support email in developer dashboard.

## Category

Productivity or Social & Communication.

## Single purpose

Export the user's own Discord message history and attachments to local files.
