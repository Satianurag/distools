# Chrome Web Store — copy-paste dashboard guide

Use this file when filling the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole). Screenshots are the only item you must add yourself.

---

## Package to upload

Upload the zip from **GitHub Releases** (built without dev junk):

**https://github.com/Satianurag/distools/releases**

Or build locally: `bash scripts/build-release.sh`

---

## Store listing

| Field | Value |
|-------|--------|
| **Name** | Distools |
| **Short description** (max 132 chars) | Export Discord channels, DMs, threads & servers to HTML/JSON/TXT/CSV on your disk — using your own session. Local only. |
| **Category** | Productivity *(or Social & Communication)* |
| **Language** | English |
| **Homepage URL** | https://github.com/Satianurag/distools |
| **Support URL** | https://github.com/Satianurag/distools/issues |
| **Privacy policy URL** | https://satianurag.github.io/distools/privacy-policy.html |

### Detailed description (paste as-is)

```
Distools exports Discord conversations you can access with your logged-in account to files on your own computer.

WHAT YOU CAN DO
• Export the current channel in one click (HTML, JSON, TXT, or CSV).
• Download attachments into a files folder next to the transcript.
• Export a whole server: pick channels, include threads, resume interrupted exports.
• List and export direct messages and group chats.
• Convert Discord's official Data Package (Settings → Privacy → Request Data) without logging in.

PRIVACY
• Processing happens locally in your browser.
• No Distools backend servers.
• Session data is used only after you accept the in-product data-use notice.
• Privacy policy: https://satianurag.github.io/distools/privacy-policy.html

NOT AFFILIATED WITH DISCORD INC. Discord's Terms of Service restrict automating user accounts. Use at your own risk.
```

---

## Single purpose

**Paste in “Single purpose description”:**

```
Distools has one purpose: export the user's own Discord message history and optional attachments from channels, DMs, threads, or servers they select into local files (HTML, JSON, TXT, or CSV) on the user's computer. All processing is local; no Distools servers are involved.
```

---

## Permission justifications (Privacy → Permission justification)

### webRequest

```
After the user accepts the in-product data-use notice, Distools registers a listener on https://discord.com/api/v9/* and v10/* to passively read the Authorization header from requests the official Discord web client already sends. This header is required to call Discord's REST API for the channel, DM, or server the user chooses to export. No other request data is collected. The listener is removed if consent is revoked.
```

### storage

```
Store the user's data-use consent flag and export preference defaults (format, include files, include threads) in chrome.storage.local on the device. Session credentials and optional bot token are stored in chrome.storage.session only for the browser session.
```

### sidePanel

```
Show the main Distools UI in Chrome's side panel while the user is on discord.com so they can export the current channel, scan a server, load DMs, or open settings without leaving Discord.
```

### Host: https://discord.com/*

```
Call Discord's official REST API (v10) to read channel metadata, messages, threads, and server structure for exports the user explicitly requests.
```

### Host: https://cdn.discordapp.com/* and https://media.discordapp.net/*

```
When the user opts in to download attachments, fetch attachment files from Discord's CDN and save them locally next to the export. Not used when the user exports transcripts only.
```

---

## Privacy practices tab (Data use)

Answer consistently with the privacy policy.

| Question | Answer |
|----------|--------|
| Does your extension collect user data? | **Yes** |
| Is data sold to third parties? | **No** |
| Is data used for creditworthiness or lending? | **No** |
| Is data used for purposes unrelated to the extension's single purpose? | **No** |

### Data types collected (check what applies)

| Type | Collected? | Notes for dashboard |
|------|------------|---------------------|
| **Personally identifiable information** | No | Distools does not collect name, email, or address from users. |
| **Authentication information** | **Yes** | Discord session Authorization header after consent; optional bot token in session storage. Used only for Discord API export. |
| **Personal communications** | **Yes** | Discord messages the user chooses to export. Processed locally; not sent to Distools servers. |
| **Website content** | **Yes** | Message text and attachment metadata from Discord channels the user exports. |
| **Web history** | **No** | Only discord.com API request headers after consent, not general browsing history. |

### Certification statements

Check all that apply per the form (typically):

- [x] I do not sell or transfer user data to third parties for purposes unrelated to the item's functionality.
- [x] I do not use or transfer user data for purposes unrelated to the item's functionality.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

---

## Notes for reviewer (paste in full)

```
TEST STEPS
1. Install the uploaded package (or load unpacked from https://github.com/Satianurag/distools).
2. Open https://discord.com and sign in.
3. Open any text channel or DM.
4. Click the Distools toolbar icon — the side panel opens on discord.com.
5. On first use: read the data-use notice, check "I understand and agree", click Continue.
6. Click "Export this channel" (or Quick export) — an export tab opens.
7. Click "Choose folder & start", pick a folder, keep the export tab open until status shows Done.
8. Open the created folder — transcript file (e.g. transcript.html) and optional files/ subfolder.

CONSENT & webRequest
- chrome.webRequest.onSendHeaders is NOT registered until the user grants consent (consent.js + background.js syncCaptureWithConsent).
- Session header is stored in chrome.storage.session with a 30-minute TTL; cleared on 401, revoke, or extension reload.

DATA PACKAGE IMPORT
- Import tab opens import.html — local folder only, no Discord login, no webRequest.

PRIVACY POLICY
https://satianurag.github.io/distools/privacy-policy.html

SOURCE (public)
https://github.com/Satianurag/distools

Not affiliated with Discord Inc.
```

---

## Developer account checklist

- [ ] Chrome Web Store developer account registered ($5 one-time, if not already).
- [ ] **Support contact**: dashboard may require an email on the developer account — use your Google account email or add a public email on your GitHub profile. Support **URL** is https://github.com/Satianurag/distools/issues
- [ ] Upload zip from Releases.
- [ ] Paste fields above.
- [ ] Add screenshots (1280×800) — **only manual step left**.
- [ ] Submit for review.

---

## After approval

- Add Chrome Web Store link to README.
- Tag releases when version bumps: `bash scripts/build-release.sh` then upload to GitHub Releases.
