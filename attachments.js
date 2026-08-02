// Filename hygiene for saved attachments.
// Attachments are fetched and streamed to disk by the export tab (see
// export.js): fetch() -> response.body.pipeTo(fileWritable). Nothing here
// touches chrome.downloads, and no binary is ever held in memory in full.

const BACKSLASH = String.fromCharCode(92);
const ILLEGAL = new Set(['/', ':', '*', '?', '"', '<', '>', '|', BACKSLASH]);

export function sanitizeName(name) {
  const raw = name == null ? '' : String(name);
  let out = '';
  for (const ch of raw) {
    if (ch.codePointAt(0) < 0x20) continue; // drop control characters
    out += ILLEGAL.has(ch) ? '_' : ch;
  }
  while (out.startsWith('.')) out = out.slice(1); // no leading dots (., .., hidden)
  out = out.trim();
  if (!out) out = 'file';
  // Truncate the base name rather than the tail, so a very long filename does
  // not lose its extension and stop opening with the right app.
  if (out.length > 120) {
    const dot = out.lastIndexOf('.');
    const ext = dot > 0 && out.length - dot <= 12 ? out.slice(dot) : '';
    out = out.slice(0, 120 - ext.length).trim() + ext;
  }
  return out;
}
