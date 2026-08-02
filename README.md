# Distools

Chrome extension (Manifest V3) to export Discord channels, DMs, threads, and servers to your computer — HTML, JSON, TXT, or CSV, with optional attachment downloads.

**Not affiliated with Discord Inc.** Automating a user account may violate Discord's Terms of Service. Use responsibly.

## Links

| | |
|--|--|
| **Privacy policy** | https://satianurag.github.io/distools/privacy-policy.html |
| **Support / bugs** | https://github.com/Satianurag/distools/issues |
| **Chrome Web Store upload zip** | [Releases](https://github.com/Satianurag/distools/releases) |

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

## Build store zip

```bash
bash scripts/build-release.sh
```

Produces `distools-<version>.zip` for Chrome Web Store upload (extension files only).

## Chrome Web Store submission

Copy-paste dashboard text: [`store-listing/DASHBOARD_COPY.md`](store-listing/DASHBOARD_COPY.md)

**Still manual:** screenshots (1280×800).

## License

MIT — see [LICENSE](LICENSE).
