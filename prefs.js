// User preferences — defaults for quick export and form pre-fill.

export const PREFS_KEY = "userPrefs.v1";
export const BOT_TOKEN_KEY = "botToken";
export const CHECKPOINT_KEY = "serverCheckpoint.v1";

const DEFAULTS = {
  format: "html",
  withFiles: false,
  includeThreads: true,
  includeArchived: true,
  useBot: false,
};

export async function loadPrefs() {
  try {
    const stored = await chrome.storage.local.get(PREFS_KEY);
    const p = stored?.[PREFS_KEY];
    return { ...DEFAULTS, ...(p && typeof p === "object" ? p : {}) };
  } catch (_) {
    return { ...DEFAULTS };
  }
}

export async function savePrefs(partial) {
  const current = await loadPrefs();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [PREFS_KEY]: next });
  return next;
}

export function formatLabel(fmt) {
  return { html: "HTML", json: "JSON", txt: "TXT", csv: "CSV" }[fmt] || String(fmt).toUpperCase();
}

export function quickHintText(prefs) {
  const parts = [formatLabel(prefs.format)];
  if (prefs.withFiles) parts.push("with files");
  return parts.join(" · ");
}

export async function loadCheckpoint() {
  try {
    const stored = await chrome.storage.local.get(CHECKPOINT_KEY);
    return stored?.[CHECKPOINT_KEY] || null;
  } catch (_) {
    return null;
  }
}

export async function clearCheckpoint() {
  await chrome.storage.local.remove(CHECKPOINT_KEY);
}

export async function saveBotToken(token) {
  if (token) await chrome.storage.session.set({ [BOT_TOKEN_KEY]: token });
  else await chrome.storage.session.remove(BOT_TOKEN_KEY);
}

export async function getBotToken() {
  try {
    const { [BOT_TOKEN_KEY]: t } = await chrome.storage.session.get(BOT_TOKEN_KEY);
    return t || "";
  } catch (_) {
    return "";
  }
}
