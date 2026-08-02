# Distools

Chrome extension (Manifest V3) to export Discord channels, DMs, threads, and servers to your computer — HTML, JSON, TXT, or CSV, with optional attachment downloads.

**Not affiliated with Discord Inc.** Automating a user account may violate Discord's Terms of Service. Use responsibly.

## Install (development)

1. Clone this repo.
2. Open `chrome://extensions` → enable **Developer mode**.
3. **Load unpacked** → select this folder.
4. Open [discord.com](https://discord.com), click the Distools icon → side panel opens.

## Features

- **Quick export** — one click for the current channel (defaults in Settings).
- **Server export** — scan channels, pick what to export, resume interrupted jobs.
- **DMs** — list and export conversations.
- **Data package import** — convert Discord's official data export to readable files (no login).
- **Streaming export** — writes in batches so large channels stay stable.
- **Consent-gated** session use; revoke anytime in Settings.

## Privacy

- [Privacy policy](https://satianurag.github.io/distools/privacy-policy.html) (for Chrome Web Store and users).
- All export data stays on your device. Only Discord's API/CDN is contacted.

## Project structure

| File | Role |
|------|------|
| `manifest.json` | Extension manifest (MV3) |
| `background.js` | API paging, auth capture, export orchestration |
| `sidepanel.html` / `popup.js` | Main UI |
| `export.html` / `export.js` | Folder streaming export tab |
| `import.html` / `import.js` | Data package converter |
| `formats.js` | HTML / JSON / TXT / CSV serializers |
| `consent.js` | Data-use consent gate |

## Chrome Web Store

Listing assets and submission notes: see `store-listing/SUBMISSION.md`.

## License

MIT — see [LICENSE](LICENSE).
