import { buildServerIndexHtml, buildServerIndexCsv, dmLabel } from "./formats.js";
import { CONSENT_KEY, hasConsent, revokeConsent } from "./consent.js";
import { CHECKPOINT_KEY, PREFS_KEY } from "./prefs.js";

// ============================================================================
// Distools - background service worker (MV3)
// Single job: export the full message history of the channel the user is on.
//
// REST: https://discord.com/api/v10/ (current recommended API version)
// Auth via the `authorization` header (raw user token, no "Bot " prefix).
// Headers are captured passively from the official web client after user consent.
// Rate limits per https://docs.discord.com/developers/topics/rate-limits
// ============================================================================

const API_BASE = "https://discord.com/api/v10";
const API_PREFIXES = [
  "https://discord.com/api/v9/",
  "https://discord.com/api/v10/",
];
const PAGE_LIMIT = 100; // hard max for GET channel messages

// --- Live-captured auth headers -------------------------------------------
// Discord's web client constantly hits /api, so we passively capture the
// headers it sends and reuse them. This is version-proof: no localStorage /
// webpack token scraping that breaks on every client update.
let capturedHeaders = null; // { authorization, xSuperProperties, locale, timezone, capturedAt }

// The captured session header is treated as a short-lived credential: it is
// only considered usable for TOKEN_TTL_MS after the moment it was captured.
// Every Discord API request the browser makes refreshes it, so an active
// user never notices the expiry, while a token left behind by a Discord tab
// that was closed hours ago is discarded instead of being reused. This is a
// lazy check on read rather than a timer, because MV3 service workers are
// torn down at will and timers do not survive that.
const TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes

function headersAreFresh(h) {
  if (!h || !h.authorization) return false;
  const age = Date.now() - (h.capturedAt || 0);
  return age >= 0 && age < TOKEN_TTL_MS;
}

async function forgetHeaders() {
  capturedHeaders = null;
  try {
    await chrome.storage.session.remove("capturedHeaders");
  } catch (e) {}
}

function isDiscordApiUrl(url) {
  for (const p of API_PREFIXES) {
    if (url.startsWith(p)) return true;
  }
  return false;
}

const CAPTURE_FILTER = {
  urls: ["https://discord.com/api/v9/*", "https://discord.com/api/v10/*"],
};
const CAPTURE_EXTRA = ["requestHeaders", "extraHeaders"];

function onSendHeadersCapture(details) {
  if (!isDiscordApiUrl(details.url)) return;
  const h = {};
  for (const { name, value } of details.requestHeaders || []) {
    h[name.toLowerCase()] = value;
  }
  if (!h["authorization"]) return;
  capturedHeaders = {
    authorization: h["authorization"],
    xSuperProperties: h["x-super-properties"] || null,
    locale: h["x-discord-locale"] || "en-US",
    timezone: h["x-discord-timezone"] || "UTC",
    capturedAt: Date.now(),
  };
  chrome.storage.session.set({ capturedHeaders }).catch(() => {});
}

let captureRegistered = false;

function registerHeaderCapture() {
  if (captureRegistered) return;
  chrome.webRequest.onSendHeaders.addListener(
    onSendHeadersCapture,
    CAPTURE_FILTER,
    CAPTURE_EXTRA
  );
  captureRegistered = true;
}

function unregisterHeaderCapture() {
  if (!captureRegistered) return;
  chrome.webRequest.onSendHeaders.removeListener(onSendHeadersCapture);
  captureRegistered = false;
}

async function syncCaptureWithConsent() {
  if (await hasConsent()) {
    registerHeaderCapture();
  } else {
    unregisterHeaderCapture();
    await forgetHeaders();
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CONSENT_KEY]) {
    syncCaptureWithConsent();
  }
});

syncCaptureWithConsent();

// --- Side panel (primary UI on discord.com) --------------------------------
const DISCORD_PREFIX = "https://discord.com/";

function initSidePanel() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status !== "complete" || !tab?.url) return;
    const onDiscord = tab.url.startsWith(DISCORD_PREFIX);
    try {
      await chrome.sidePanel.setOptions({
        tabId,
        path: onDiscord ? "sidepanel.html" : undefined,
        enabled: onDiscord,
      });
    } catch (_) {}
  });
}

initSidePanel();

async function ensureHeaders() {
  const prefs = await loadBotPrefs();
  if (prefs.useBot) {
    const { botToken } = await chrome.storage.session.get("botToken");
    if (botToken && String(botToken).trim()) {
      return {
        authorization: "Bot " + String(botToken).trim(),
        xSuperProperties: null,
        locale: "en-US",
        timezone: "UTC",
        capturedAt: Date.now(),
        isBot: true,
      };
    }
  }
  if (headersAreFresh(capturedHeaders)) return capturedHeaders;
  if (capturedHeaders) await forgetHeaders();
  const { capturedHeaders: stored } = await chrome.storage.session.get("capturedHeaders");
  if (headersAreFresh(stored)) {
    capturedHeaders = stored;
    return capturedHeaders;
  }
  if (stored) await forgetHeaders();
  return null;
}

async function loadBotPrefs() {
  try {
    const stored = await chrome.storage.local.get(PREFS_KEY);
    const userPrefs = stored?.[PREFS_KEY];
    return { useBot: !!(userPrefs && userPrefs.useBot) };
  } catch (_) {
    return { useBot: false };
  }
}

async function saveCheckpoint(data) {
  await chrome.storage.local.set({ [CHECKPOINT_KEY]: data });
}

async function loadCheckpoint(guildId) {
  try {
    const stored = await chrome.storage.local.get(CHECKPOINT_KEY);
    const cp = stored?.[CHECKPOINT_KEY];
    if (!cp || cp.guildId !== guildId) return null;
    return cp;
  } catch (_) {
    return null;
  }
}

async function clearCheckpoint() {
  await chrome.storage.local.remove(CHECKPOINT_KEY);
}

function unitKey(kind, id) {
  return `${kind}:${id}`;
}

// Wait until we have a token, up to `timeoutMs`. Discord fires API requests
// within seconds of the tab being active (heartbeats, acks, message loads).
function waitForHeaders(timeoutMs = 12000, isCancelled) {
  return new Promise(async (resolve) => {
    const existing = await ensureHeaders();
    if (existing) return resolve(existing);
    const started = Date.now();
    const timer = setInterval(async () => {
      if (isCancelled?.()) {
        clearInterval(timer);
        resolve(null);
        return;
      }
      const h = await ensureHeaders();
      if (h) {
        clearInterval(timer);
        resolve(h);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(null);
      }
    }, 400);
  });
}

// --- HTTP helpers ----------------------------------------------------------
function buildRequestHeaders(h) {
  const headers = { authorization: h.authorization };
  // Mirror the official client so the request looks native.
  if (h.xSuperProperties) headers["x-super-properties"] = h.xSuperProperties;
  headers["x-discord-locale"] = h.locale;
  headers["x-discord-timezone"] = h.timezone;
  headers["accept"] = "*/*";
  return headers;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A single GET that fully honours Discord's rate-limit contract and retries
// transient failures. Returns { ok, status, json } or throws a fatal error.
async function apiGet(path, headers, onNotice, isCancelled) {
  let attempt = 0;
  while (true) {
    if (isCancelled?.()) throw new Error("CANCELLED");
    attempt++;
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method: "GET",
        // The captured Authorization header is the only credential used;
        // no cookies are attached, so there is exactly one auth path.
        headers: buildRequestHeaders(headers),
        credentials: "omit",
      });
    } catch (netErr) {
      // Network blip: exponential backoff, capped.
      if (attempt > 6) throw new Error("Network error: " + netErr.message);
      const wait = Math.min(1000 * 2 ** attempt, 15000);
      onNotice?.(`Network issue, retrying in ${Math.round(wait / 1000)}s\u2026`);
      await sleep(wait);
      if (isCancelled?.()) throw new Error("CANCELLED");
      continue;
    }

    // Proactively respect the bucket so we rarely even hit a 429.
    const remaining = parseFloat(res.headers.get("X-RateLimit-Remaining"));
    const resetAfter = parseFloat(res.headers.get("X-RateLimit-Reset-After"));

    if (res.status === 429) {
      // Prefer JSON retry_after, fall back to Retry-After header.
      let retryAfter = parseFloat(res.headers.get("Retry-After"));
      let isGlobal = res.headers.get("X-RateLimit-Global") === "true";
      try {
        const body = await res.clone().json();
        if (typeof body.retry_after === "number") retryAfter = body.retry_after;
        if (typeof body.global === "boolean") isGlobal = body.global;
      } catch (_) {}
      const waitMs = Math.max((retryAfter || 1) * 1000 + 250, 500);
      onNotice?.(
        `${isGlobal ? "Global" : ""} rate limited by Discord \u2014 waiting ${(waitMs / 1000).toFixed(1)}s\u2026`
      );
      await sleep(waitMs);
      if (isCancelled?.()) throw new Error("CANCELLED");
      continue; // retry same page
    }

    if (res.status === 401) {
      await forgetHeaders();
      throw new Error("AUTH_INVALID");
    }
    if (res.status === 403) throw new Error("FORBIDDEN");
    if (res.status === 404) throw new Error("NOT_FOUND");
    if (res.status >= 500) {
      if (attempt > 6) throw new Error("Discord server error (" + res.status + ")");
      const wait = Math.min(1000 * 2 ** attempt, 15000);
      onNotice?.(`Discord hiccup (${res.status}), retrying in ${Math.round(wait / 1000)}s\u2026`);
      await sleep(wait);
      if (isCancelled?.()) throw new Error("CANCELLED");
      continue;
    }
    if (!res.ok) throw new Error("Request failed (" + res.status + ")");

    const json = await res.json();

    // If this was the last request in the bucket, pause until it resets so the
    // next page doesn't trigger a 429 at all.
    if (remaining === 0 && resetAfter > 0) {
      await sleep(resetAfter * 1000 + 250);
    }
    return json;
  }
}

async function apiPost(path, headers, body, onNotice) {
  let attempt = 0;
  while (true) {
    attempt++;
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method: "POST",
        headers: { ...buildRequestHeaders(headers), "content-type": "application/json" },
        credentials: "omit",
        body: JSON.stringify(body),
      });
    } catch (netErr) {
      if (attempt > 6) throw new Error("Network error: " + netErr.message);
      const wait = Math.min(1000 * 2 ** attempt, 15000);
      onNotice?.(`Network issue, retrying in ${Math.round(wait / 1000)}s\u2026`);
      await sleep(wait);
      continue;
    }

    if (res.status === 429) {
      let retryAfter = parseFloat(res.headers.get("Retry-After"));
      try {
        const b = await res.clone().json();
        if (typeof b.retry_after === "number") retryAfter = b.retry_after;
      } catch (_) {}
      const waitMs = Math.max((retryAfter || 1) * 1000 + 250, 500);
      onNotice?.(`Rate limited \u2014 waiting ${(waitMs / 1000).toFixed(1)}s\u2026`);
      await sleep(waitMs);
      continue;
    }

    if (res.status === 401) {
      await forgetHeaders();
      throw new Error("AUTH_INVALID");
    }
    if (!res.ok) throw new Error("Request failed (" + res.status + ")");
    return await res.json();
  }
}

async function refreshAttachmentUrls(urls, headers, onNotice) {
  if (!urls.length) return {};
  const data = await apiPost("/attachments/refresh-urls", headers, { attachment_urls: urls }, onNotice);
  const map = {};
  for (const item of data.refreshed_urls || []) {
    if (item?.original && item?.refreshed) map[item.original] = item.refreshed;
  }
  return map;
}

// --- Channel metadata (for filename / title) ------------------------------
async function getChannelMeta(channelId, headers, onNotice) {
  try {
    const ch = await apiGet(`/channels/${channelId}`, headers, onNotice);
    let name = ch.name;
    if (!name) {
      // DM / group DM have no name -> derive from recipients.
      if (Array.isArray(ch.recipients) && ch.recipients.length) {
        name = ch.recipients
          .map((r) => r.global_name || r.username)
          .filter(Boolean)
          .join(", ");
      }
    }
    return {
      id: channelId,
      name: name || `channel-${channelId}`,
      type: ch.type,
      guildId: ch.guild_id || null,
      topic: ch.topic || null,
    };
  } catch (e) {
    // Metadata is best-effort; never block the export over it.
    return { id: channelId, name: `channel-${channelId}`, type: null, guildId: null, topic: null };
  }
}

// --- The one job: page backwards through the whole channel -----------------
// Channel types: 0 text, 2 voice, 5 announcement, 13 stage carry their own
// messages; 15 forum & 16 media hold only posts (threads); 10/11/12 are
// threads; 4 is a category (container, skipped).
const CT = {
  TEXT: 0, DM: 1, VOICE: 2, GROUP_DM: 3, CATEGORY: 4, ANNOUNCEMENT: 5,
  ANNOUNCEMENT_THREAD: 10, PUBLIC_THREAD: 11, PRIVATE_THREAD: 12,
  STAGE: 13, FORUM: 15, MEDIA: 16,
};
const MESSAGE_TYPES = new Set([CT.TEXT, CT.VOICE, CT.ANNOUNCEMENT, CT.STAGE]);
const THREAD_ONLY_TYPES = new Set([CT.FORUM, CT.MEDIA]);

function channelTypeLabel(t) {
  switch (t) {
    case CT.TEXT: return "text";
    case CT.VOICE: return "voice";
    case CT.ANNOUNCEMENT: return "announcement";
    case CT.STAGE: return "stage";
    case CT.FORUM: return "forum";
    case CT.MEDIA: return "media";
    case CT.ANNOUNCEMENT_THREAD:
    case CT.PUBLIC_THREAD:
    case CT.PRIVATE_THREAD: return "thread";
    default: return "other";
  }
}

function folderSafe(s) {
  return String(s == null ? "" : s).replace(/[^\w\-\u00C0-\uFFFF ]+/g, "_").slice(0, 60).trim();
}

async function getGuildName(guildId, headers) {
  try {
    const g = await apiGet(`/guilds/${guildId}`, headers);
    return g && g.name ? g.name : `guild-${guildId}`;
  } catch (_) {
    return `guild-${guildId}`;
  }
}

async function getGuildChannels(guildId, headers, onNotice) {
  const list = await apiGet(`/guilds/${guildId}/channels`, headers, onNotice);
  return Array.isArray(list) ? list : [];
}

// List the current user's open DMs and group DMs (one cheap API call).
// Returns [{ id, type, typeLabel, label }] sorted by most recent activity.
async function listDMChannels(headers, onNotice) {
  const list = await apiGet(`/users/@me/channels`, headers, onNotice);
  const arr = Array.isArray(list) ? list : [];
  const dms = arr
    .filter((c) => c && (c.type === CT.DM || c.type === CT.GROUP_DM))
    .map((c) => ({
      id: c.id,
      type: c.type,
      typeLabel: c.type === CT.GROUP_DM ? "group" : "dm",
      label: dmLabel(c),
      lastId: c.last_message_id || "0",
    }));
  // Most recent first (snowflake ids are time-ordered).
  dms.sort((a, b) => {
    try {
      const x = BigInt(a.lastId || "0");
      const y = BigInt(b.lastId || "0");
      return y > x ? 1 : y < x ? -1 : 0; // most recent first, stable on ties
    } catch (_) { return 0; }
  });
  return dms;
}

async function getActiveThreads(guildId, headers, onNotice) {
  try {
    const res = await apiGet(`/guilds/${guildId}/threads/active`, headers, onNotice);
    return Array.isArray(res && res.threads) ? res.threads : [];
  } catch (_) {
    return []; // best-effort: some accounts/servers may not return this
  }
}

// Page through a channel's archived threads. `kind` is "public" or "private".
// The pagination cursor is the ISO archive_timestamp of the last thread.
async function getArchivedThreads(channelId, headers, kind, onNotice) {
  const out = [];
  let before = null;
  for (let guard = 0; guard < 200; guard++) {
    const q = new URLSearchParams({ limit: "100" });
    if (before) q.set("before", before);
    let res;
    try {
      res = await apiGet(`/channels/${channelId}/threads/archived/${kind}?${q.toString()}`, headers, onNotice);
    } catch (_) {
      break; // no permission / unsupported -> stop; archived is best-effort
    }
    const threads = Array.isArray(res && res.threads) ? res.threads : [];
    for (const t of threads) out.push(t);
    if (!threads.length || !(res && res.has_more)) break;
    const last = threads[threads.length - 1];
    before = last && last.thread_metadata && last.thread_metadata.archive_timestamp;
    if (!before) break;
  }
  return out;
}

// Read the server's channel + active-thread tree (cheap: 2-3 API calls).
async function scanServer(guildId, headers, onProgress) {
  onProgress && onProgress({ phase: "scan", text: "Reading server channels\u2026" });
  const [name, channels, activeThreads] = await Promise.all([
    getGuildName(guildId, headers),
    getGuildChannels(guildId, headers, (t) => onProgress && onProgress({ phase: "scan", text: t })),
    getActiveThreads(guildId, headers, (t) => onProgress && onProgress({ phase: "scan", text: t })),
  ]);

  const catName = {};
  for (const c of channels) if (c.type === CT.CATEGORY) catName[c.id] = c.name || "";

  const threadsByParent = {};
  for (const t of activeThreads) {
    (threadsByParent[t.parent_id] = threadsByParent[t.parent_id] || []).push({
      id: t.id, name: t.name || `thread-${t.id}`, type: t.type, parentId: t.parent_id, archived: false,
    });
  }

  const exportable = channels
    .filter((c) => MESSAGE_TYPES.has(c.type) || THREAD_ONLY_TYPES.has(c.type))
    .sort((a, b) => (a.position || 0) - (b.position || 0));

  const result = exportable.map((c) => ({
    id: c.id,
    name: c.name || `channel-${c.id}`,
    type: c.type,
    typeLabel: channelTypeLabel(c.type),
    category: c.parent_id ? (catName[c.parent_id] || "") : "",
    threadOnly: THREAD_ONLY_TYPES.has(c.type),
    activeThreads: threadsByParent[c.id] || [],
  }));

  return { guild: { id: guildId, name }, channels: result };
}

function serverStatusFor(e) {
  const m = e && e.message ? e.message : String(e);
  if (m === "FORBIDDEN") return "no access";
  if (m === "NOT_FOUND") return "not found";
  if (m === "AUTH_INVALID") return "auth error";
  return "error";
}

// --- Orchestration ---------------------------------------------------------
let running = false;

// No manual keep-alive timer: every extension API call already resets the
// service worker idle timer, and every long job runs behind the connected
// "streamExport" runtime port, which keeps the worker alive for as long as
// the export tab is open.

function applyFilters(messages, filters) {
  if (!filters) return messages;
  // Date inputs are calendar days in the user's local timezone; compare against
  // each message's absolute timestamp. (m.timestamp is ISO-8601 with offset.)
  const after = filters.after ? new Date(filters.after + "T00:00:00").getTime() : null;
  const before = filters.before ? new Date(filters.before + "T23:59:59.999").getTime() : null;
  const user = filters.user ? String(filters.user).trim().toLowerCase() : "";
  const contains = filters.contains ? String(filters.contains).trim().toLowerCase() : "";
  const onlyAttachments = !!filters.onlyAttachments;
  return messages.filter((m) => {
    const t = Date.parse(m.timestamp);
    // A missing or unparseable timestamp yields NaN, and every comparison with
    // NaN is false - which would silently drop the message whenever a date
    // filter is active. Keep it instead; only filter what we can actually date.
    if (!Number.isNaN(t)) {
      if (after !== null && !(t >= after)) return false;
      if (before !== null && !(t <= before)) return false;
    }
    if (onlyAttachments && !(Array.isArray(m.attachments) && m.attachments.length)) return false;
    if (user) {
      const a = m.author || {};
      const hay = [a.username, a.global_name, a.id].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(user)) return false;
    }
    if (contains && !String(m.content || "").toLowerCase().includes(contains)) return false;
    return true;
  });
}

// Human-readable description of which filters were applied.
function filterCriteria(filters) {
  const parts = [];
  if (filters.after) parts.push("after " + filters.after);
  if (filters.before) parts.push("before " + filters.before);
  if (filters.user) parts.push("from " + filters.user);
  if (filters.contains) parts.push('containing "' + filters.contains + '"');
  if (filters.onlyAttachments) parts.push("with files only");
  return parts.join(", ");
}

// --- Message handling ------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.action === "listDMs") {
    (async () => {
      try {
        const headers = await waitForHeaders();
        if (!headers) throw new Error("NO_TOKEN");
        const dms = await listDMChannels(headers, (t) =>
          chrome.runtime.sendMessage({ action: "progress", payload: { phase: "scan", text: t } }).catch(() => {})
        );
        sendResponse({ ok: true, dms });
      } catch (e) {
        sendResponse({ ok: false, error: friendlyError(e) });
      }
    })();
    return true;
  }
  if (msg?.action === "getChannelInfo") {
    (async () => {
      try {
        const headers = await waitForHeaders();
        if (!headers) throw new Error("NO_TOKEN");
        const meta = await getChannelMeta(msg.channelId, headers);
        sendResponse({ ok: true, meta });
      } catch (e) {
        sendResponse({ ok: false, error: friendlyError(e) });
      }
    })();
    return true;
  }
  if (msg?.action === "sessionStatus") {
    (async () => {
      const headers = await ensureHeaders();
      const prefs = await loadBotPrefs();
      sendResponse({
        ok: true,
        connected: !!headers,
        mode: headers?.isBot ? "bot" : prefs.useBot ? "bot-missing" : "session",
      });
    })();
    return true;
  }
  if (msg?.action === "revokeAll") {
    (async () => {
      await revokeConsent();
      await forgetHeaders();
      await chrome.storage.session.remove("botToken");
      await clearCheckpoint();
      unregisterHeaderCapture();
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg?.action === "clearCheckpoint") {
    clearCheckpoint().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.action === "getCheckpoint") {
    (async () => {
      const stored = await chrome.storage.local.get(CHECKPOINT_KEY);
      sendResponse({ ok: true, checkpoint: stored?.[CHECKPOINT_KEY] || null });
    })();
    return true;
  }
  if (msg?.action === "refreshAttachmentUrls") {
    (async () => {
      try {
        const headers = await ensureHeaders();
        if (!headers) throw new Error("NO_TOKEN");
        const urls = Array.isArray(msg.urls) ? msg.urls : [];
        const map = await refreshAttachmentUrls(urls, headers);
        sendResponse({ ok: true, map });
      } catch (e) {
        sendResponse({ ok: false, error: friendlyError(e) });
      }
    })();
    return true;
  }
  if (msg?.action === "scanServer") {
    (async () => {
      try {
        const headers = await waitForHeaders();
        if (!headers) throw new Error("NO_TOKEN");
        const data = await scanServer(msg.guildId, headers, (p) =>
          chrome.runtime.sendMessage({ action: "progress", payload: p }).catch(() => {})
        );
        sendResponse({ ok: true, guild: data.guild, channels: data.channels });
      } catch (e) {
        sendResponse({ ok: false, error: friendlyError(e) });
      }
    })();
    return true; // async
  }
});

function friendlyError(e) {
  const m = e && e.message ? e.message : String(e);
  switch (m) {
    case "NO_TOKEN":
      return "Couldn't detect your Discord session. Open discord.com in this tab, click any channel once, then try again.";
    case "AUTH_INVALID":
      return "Discord rejected the session token. Refresh Discord and retry.";
    case "FORBIDDEN":
      return "No permission to read this channel's history (missing Read Message History).";
    case "NOT_FOUND":
      return "Channel not found. Make sure you're viewing a real text channel or DM.";
    default:
      return m;
  }
}

// ============================================================================
// Streaming folder export (P0a) \u2014 pairs with export.html / export.js.
//
// Rather than fetching EVERY message into memory and building one big string,
// which peaks at ~2x the transcript size in RAM and can crash the worker on
// very large channels, we page the channel FORWARD in chronological order and
// hand each 100-message batch to
// a dedicated export tab, which writes it straight to a user-chosen folder via
// the File System Access API. Memory stays flat (~one batch) no matter how big
// the channel is.
//
// Why forward paging: Discord only lets you walk a channel from a cursor. To
// emit oldest\u2192newest without buffering the whole history, we pass `after` and
// advance it to the newest id of each (reversed) batch \u2014 the same technique
// DiscordChatExporter uses. Verified against the API (8 Jul 2026):
//   GET /channels/{id}/messages?after={id}&limit=100  -> the batch just newer
//   than {id}, returned newest-first; reverse it for chronological order.
// This is exactly one GET per 100 messages \u2014 identical request volume to the
// classic backward walk, so it stays within the same rate-limit budget.
// ============================================================================
async function streamMessagesForward(channelId, headers, onBatch, onProgress, isCancelled) {
  let after = "0"; // snowflake 0 = from the very first message
  let total = 0;
  // 100k pages x 100 messages = 10M messages, far beyond any real channel.
  for (let guard = 0; guard < 100000; guard++) {
    if (isCancelled?.()) throw new Error("CANCELLED");
    const q = new URLSearchParams({ limit: String(PAGE_LIMIT), after });
    const batch = await apiGet(
      `/channels/${channelId}/messages?${q.toString()}`,
      headers,
      (notice) => onProgress(total, notice),
      isCancelled
    );
    if (!Array.isArray(batch) || batch.length === 0) break; // reached newest / empty

    // Discord returns newest\u2192oldest; reverse for chronological writing.
    const asc = batch.slice().reverse();
    const newestId = asc[asc.length - 1].id;
    // Progress guard: if the cursor didn't advance, stop (never loop forever).
    try { if (BigInt(newestId) <= BigInt(after)) break; } catch (_) {}

    await onBatch(asc); // caller applies backpressure (awaits the page's ack)
    total += asc.length;
    after = newestId;
    onProgress(total, null);

    if (batch.length < PAGE_LIMIT) break; // last (partial) page
  }
  return total;
}

// The export tab opens a long-lived port and drives the whole job over it, so
// closing the popup never interrupts it (the tab stays open until finished).
//
// Every job kind - one channel, files only, or a whole server - runs through
// this one protocol. The worker fetches and paginates; the tab owns the disk.
// The worker never touches chrome.downloads and never builds a Blob, so no
// "downloads" or "offscreen" permission is needed anywhere in the extension.
//
//   -> start        { kind, ... }        tab asks for a job
//   <- phase        { text }             human-readable stage
//   <- exportStart  { rootName }         tab creates the top-level folder
//   <- unitStart    { path, filesPath, meta, format, ... }
//   <- batch        { messages }         tab writes, then acks
//   <- unitEnd      {}                   tab closes the file, acks with counts
//   <- extraFile    { path, content }    index.html / index.csv
//   <- done         { ... }
//
// Every message that must not be overtaken carries an ackId; the worker waits
// for the tab's ack before continuing. That is the backpressure that keeps
// memory flat: at most one batch is ever in flight.

const EXT_FOR = { html: "html", json: "json", txt: "txt", csv: "csv" };

function stampNow() {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
}

// Stream one channel or thread into one transcript file on the tab's side.
async function streamUnit(unit, headers, port, ask, isCancelled) {
  await ask({
    type: "unitStart",
    path: unit.path,
    filesPath: unit.filesPath,
    meta: unit.meta,
    format: unit.format,
    withFiles: unit.withFiles,
    transcript: unit.transcript,
    label: unit.label || null,
  });

  let kept = 0;
  const scannedTotal = await streamMessagesForward(
    unit.channelId,
    headers,
    async (batch) => {
      if (isCancelled()) throw new Error("CANCELLED");
      const use = unit.filters ? applyFilters(batch, unit.filters) : batch;
      if (!use.length) return;
      kept += use.length;
      await ask({ type: "batch", messages: use });
    },
    (scanned, notice) =>
      port.postMessage({
        type: "progress",
        scanned,
        kept,
        label: unit.label || null,
        text: notice || null,
      }),
    isCancelled
  );

  const end = await ask({ type: "unitEnd" });
  return {
    kept,
    scanned: scannedTotal,
    files: (end && end.files) || 0,
    failed: (end && end.failed) || 0,
  };
}

// --- One channel, one DM, or files-only ------------------------------------
async function runChannelJob(msg, headers, port, ask, isCancelled) {
  const filesOnly = msg.kind === "filesOnly";

  port.postMessage({ type: "phase", phase: "meta", text: "Reading channel info\u2026" });
  const meta = await getChannelMeta(msg.channelId, headers, (t) =>
    port.postMessage({ type: "phase", phase: "meta", text: t })
  );

  const filters = filesOnly ? null : msg.filters || null;
  // Streaming can't count kept/total up front, but it can still record exactly
  // which filters were applied.
  if (filters) meta.filterSummary = `Filtered: ${filterCriteria(filters)}`;

  const name = folderSafe(meta.name) || meta.id || "channel";
  await ask({
    type: "exportStart",
    rootName: `discord-${name}-${stampNow()}${filesOnly ? "-files" : ""}`,
    kind: msg.kind || "channel",
  });

  const r = await streamUnit(
    {
      channelId: msg.channelId,
      meta,
      format: msg.format || "html",
      withFiles: filesOnly ? true : !!msg.withFiles,
      transcript: !filesOnly,
      filters,
      // "." means the export folder itself: a files-only job has no subfolder.
      path: filesOnly ? null : "transcript",
      filesPath: filesOnly ? "." : msg.withFiles ? "files" : null,
    },
    headers,
    port,
    ask,
    isCancelled
  );

  if (isCancelled()) return;
  port.postMessage({
    type: "done",
    kind: msg.kind || "channel",
    kept: r.kept,
    files: r.files,
    failed: r.failed,
  });
}

// --- A whole server --------------------------------------------------------
async function runServerJob(msg, headers, port, ask, isCancelled) {
  const resumeCp = msg.resume ? await loadCheckpoint(msg.guildId) : null;
  let guild, selected, format, ext, withFiles, includeThreads, includeArchived;
  let indexRows = [];
  let doneUnits = 0;
  let totalUnits = 0;
  const completedKeys = new Set(resumeCp?.completedUnitKeys || []);
  let rootName;

  if (resumeCp?.selected?.length) {
    guild = resumeCp.guild;
    selected = resumeCp.selected;
    format = resumeCp.format || "html";
    ext = EXT_FOR[format] || "txt";
    withFiles = !!resumeCp.withFiles;
    includeThreads = !!resumeCp.includeThreads;
    includeArchived = !!resumeCp.includeArchived;
    indexRows = resumeCp.indexRows || [];
    doneUnits = resumeCp.doneUnits || 0;
    totalUnits = resumeCp.totalUnits || 0;
    rootName = resumeCp.rootName;
    port.postMessage({ type: "phase", phase: "resume", text: "Resuming interrupted server export\u2026" });
  } else {
    port.postMessage({ type: "phase", phase: "scan", text: "Reading server\u2026" });
    const scan = await scanServer(msg.guildId, headers, (p) =>
      port.postMessage({ type: "phase", phase: "scan", text: p && p.text ? p.text : null })
    );
    guild = scan.guild;
    const channels = scan.channels;
    const wanted = new Set(msg.channelIds && msg.channelIds.length ? msg.channelIds : channels.map((c) => c.id));
    selected = channels.filter((c) => wanted.has(c.id));
    if (!selected.length) throw new Error("No channels selected to export.");
    format = msg.format || "html";
    ext = EXT_FOR[format] || "txt";
    withFiles = !!msg.withFiles;
    includeThreads = !!msg.includeThreads;
    includeArchived = !!msg.includeArchived;
    rootName = `discord-${folderSafe(guild.name) || msg.guildId}-${stampNow()}`;
    for (const c of selected) {
      totalUnits += (c.threadOnly ? 0 : 1) + (includeThreads ? c.activeThreads.length : 0);
    }
    if (!totalUnits) totalUnits = selected.length;
  }

  async function persistCheckpoint() {
    await saveCheckpoint({
      guildId: msg.guildId,
      guild,
      selected,
      format,
      withFiles,
      includeThreads,
      includeArchived,
      indexRows,
      doneUnits,
      totalUnits,
      completedUnitKeys: [...completedKeys],
      rootName,
      at: Date.now(),
    });
  }

  await ask({
    type: "exportStart",
    rootName,
    kind: "server",
    resume: !!resumeCp,
  });

  if (!resumeCp) await persistCheckpoint();

  const tick = (text) =>
    port.postMessage({ type: "unitProgress", text, count: doneUnits, total: totalUnits });

  for (const c of selected) {
    if (isCancelled()) throw new Error("CANCELLED");
    const channelFolder = `${folderSafe(c.name) || c.id} [${c.id}]`;

    if (!c.threadOnly) {
      const chKey = unitKey("channel", c.id);
      if (!completedKeys.has(chKey)) {
        tick(`Exporting #${c.name}\u2026`);
        try {
          const meta = {
            id: c.id, name: c.name, type: c.type, guildId: msg.guildId,
            topic: c.category ? `Category: ${c.category}` : null,
          };
          const r = await streamUnit(
            {
              channelId: c.id, meta, format, withFiles, transcript: true, filters: null,
              path: `${channelFolder}/transcript`,
              filesPath: withFiles ? `${channelFolder}/files` : null,
              label: `#${c.name}`,
            },
            headers, port, ask, isCancelled
          );
          indexRows.push({
            kind: "channel", name: c.name, id: c.id, typeLabel: c.typeLabel, category: c.category,
            count: r.kept, files: r.files, path: `${channelFolder}/transcript.${ext}`,
            status: r.kept ? "exported" : "empty",
          });
        } catch (e) {
          if (e && e.message === "CANCELLED") throw e;
          indexRows.push({
            kind: "channel", name: c.name, id: c.id, typeLabel: c.typeLabel, category: c.category,
            count: 0, files: 0, path: "", status: serverStatusFor(e),
          });
        }
        completedKeys.add(chKey);
        doneUnits++;
        await persistCheckpoint();
      }
    }

    if (includeThreads) {
      let threads = (c.activeThreads || []).slice();
      if (includeArchived && !resumeCp) {
        tick(`#${c.name}: finding archived threads\u2026`);
        const pub = await getArchivedThreads(c.id, headers, "public");
        const priv = await getArchivedThreads(c.id, headers, "private");
        const seen = new Set(threads.map((t) => t.id));
        for (const t of pub.concat(priv)) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          threads.push({ id: t.id, name: t.name || `thread-${t.id}`, type: t.type, parentId: c.id, archived: true });
        }
        totalUnits += threads.length - (c.activeThreads || []).length;
      }
      for (const t of threads) {
        const thKey = unitKey("thread", t.id);
        if (completedKeys.has(thKey)) continue;
        if (isCancelled()) throw new Error("CANCELLED");
        const threadFolder = folderSafe(`${t.name} [${t.id}]`) || t.id;
        tick(`#${c.name} \u203A ${t.name}\u2026`);
        try {
          const meta = {
            id: t.id, name: t.name, type: t.type, guildId: msg.guildId,
            topic: `Thread in #${c.name}${t.archived ? " (archived)" : ""}`,
          };
          const r = await streamUnit(
            {
              channelId: t.id, meta, format, withFiles, transcript: true, filters: null,
              path: `${channelFolder}/threads/${threadFolder}`,
              filesPath: withFiles ? `${channelFolder}/threads/${threadFolder} [files]` : null,
              label: `#${c.name} \u203A ${t.name}`,
            },
            headers, port, ask, isCancelled
          );
          indexRows.push({
            kind: "thread", name: t.name, id: t.id, typeLabel: "thread", category: c.name,
            count: r.kept, files: r.files, path: `${channelFolder}/threads/${threadFolder}.${ext}`,
            status: r.kept ? "exported" : "empty",
          });
        } catch (e) {
          if (e && e.message === "CANCELLED") throw e;
          indexRows.push({
            kind: "thread", name: t.name, id: t.id, typeLabel: "thread", category: c.name,
            count: 0, files: 0, path: "", status: serverStatusFor(e),
          });
        }
        completedKeys.add(thKey);
        doneUnits++;
        await persistCheckpoint();
      }
    }
  }

  // Landing page + CSV index so the whole export is navigable offline.
  await ask({ type: "extraFile", path: "index.html", content: buildServerIndexHtml(guild, indexRows) });
  await ask({ type: "extraFile", path: "index.csv", content: buildServerIndexCsv(guild, indexRows) });

  const chCount = indexRows.filter((r) => r.kind === "channel" && r.status === "exported").length;
  const thCount = indexRows.filter((r) => r.kind === "thread" && r.status === "exported").length;
  const msgTotal = indexRows.reduce((n, r) => n + (r.count || 0), 0);
  const fileTotal = indexRows.reduce((n, r) => n + (r.files || 0), 0);

  if (isCancelled()) return;
  await clearCheckpoint();
  port.postMessage({
    type: "done", kind: "server",
    channels: chCount, threads: thCount, kept: msgTotal, files: fileTotal,
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "streamExport") return;

  let cancelled = false;
  let ackSeq = 0;
  const pendingAcks = new Map(); // ackId -> resolve(ackMessage)

  // Send something the tab must act on, and resolve only once the tab says it
  // is done. The tab's ack may carry data back (per-unit file counts).
  function ask(payload) {
    return new Promise((resolve) => {
      const ackId = ++ackSeq;
      pendingAcks.set(ackId, resolve);
      try {
        port.postMessage({ ...payload, ackId });
      } catch (_) {
        pendingAcks.delete(ackId);
        resolve({});
      }
    });
  }

  port.onDisconnect.addListener(() => {
    cancelled = true;
    for (const resolve of pendingAcks.values()) resolve({});
    pendingAcks.clear();
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg) return;

    if (msg.action === "ack") {
      const resolve = pendingAcks.get(msg.ackId);
      if (resolve) {
        pendingAcks.delete(msg.ackId);
        resolve(msg);
      }
      return;
    }

    if (msg.action !== "start") return;
    if (running) {
      port.postMessage({ type: "error", error: "An export is already in progress." });
      return;
    }
    running = true;
    try {
      port.postMessage({ type: "phase", phase: "auth", text: "Detecting your Discord session\u2026" });
      const isCancelled = () => cancelled;
      const headers = await waitForHeaders(12000, isCancelled);
      if (!headers) throw new Error("NO_TOKEN");

      if (msg.kind === "server") await runServerJob(msg, headers, port, ask, isCancelled);
      else await runChannelJob(msg, headers, port, ask, isCancelled);
    } catch (e) {
      if (e && e.message === "CANCELLED") {
        /* the tab went away; stay quiet */
      } else {
        port.postMessage({ type: "error", error: friendlyError(e) });
      }
    } finally {
      running = false;
    }
  });
});
