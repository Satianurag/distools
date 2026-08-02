// Dedicated export tab: streams every kind of export - one channel, a DM, just
// the files, or a whole server - straight into a folder the user picks, using
// the File System Access API. Memory stays flat no matter how big the job is:
// the background service worker pages the API and hands us one 100-message
// batch at a time, we write it to disk and ack, and only then does the next
// batch get fetched (backpressure). Nothing is ever buffered as one big string,
// no Blob is ever created, and chrome.downloads is not used anywhere.

import { makeSerializer } from "./formats.js";
import { sanitizeName } from "./attachments.js";
import { safeUrl } from "./markdown.js";
import { requireConsentUI, hasConsent } from "./consent.js";

const infoEl = document.getElementById("info");
const startBtn = document.getElementById("startBtn");
const cancelBtn = document.getElementById("cancelBtn");
const statusEl = document.getElementById("status");
const bar = document.getElementById("bar");
const progressLabel = document.getElementById("progressLabel");

// --- Job params (passed by the popup via the URL) --------------------------
const params = new URLSearchParams(location.search);
const job = {
  kind: params.get("kind") || "channel",
  channelId: params.get("channelId") || "",
  guildId: params.get("guildId") || "",
  channelIds: [],
  format: params.get("format") || "html",
  withFiles: params.get("withFiles") === "1",
  includeThreads: params.get("includeThreads") === "1",
  includeArchived: params.get("includeArchived") === "1",
  resume: params.get("resume") === "1",
  filters: null,
};
try { const f = params.get("filters"); if (f) job.filters = JSON.parse(f); } catch (_) {}
try { const c = params.get("channelIds"); if (c) job.channelIds = JSON.parse(c); } catch (_) {}

const fmtLabel = { html: "HTML", json: "JSON", txt: "TXT", csv: "CSV" }[job.format] || job.format.toUpperCase();
const fsaSupported = typeof window.showDirectoryPicker === "function";

// --- Small DOM helpers -----------------------------------------------------
function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }

// Relative POSIX path from one directory to a target path, both expressed
// relative to the export root. Used to point transcript attachment links at
// the right files folder (a thread's folder is a sibling, not "files/").
function relPath(fromDir, toPath) {
  const norm = (p) => String(p == null ? "" : p).split("/").filter((s) => s && s !== ".");
  const from = norm(fromDir);
  const to = norm(toPath);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  const up = new Array(from.length - i).fill("..");
  return up.concat(to.slice(i)).join("/") || ".";
}

function kvRow(key, value, highlight) {
  const row = document.createElement("div");
  const k = document.createElement("span");
  k.className = "k";
  k.textContent = key;
  row.appendChild(k);
  row.appendChild(document.createTextNode(" "));
  const v = document.createElement("span");
  if (highlight) v.className = "v";
  v.textContent = String(value == null ? "" : value);
  row.appendChild(v);
  return row;
}

function renderInfo() {
  clearEl(infoEl);
  if (job.kind === "server") {
    infoEl.appendChild(kvRow("Server ID:", job.guildId, true));
    if (job.resume) infoEl.appendChild(kvRow("Mode:", "Resume interrupted export", false));
    infoEl.appendChild(kvRow("Channels:", job.channelIds.length ? `${job.channelIds.length} selected` : "all readable", false));
    infoEl.appendChild(kvRow("Threads:", job.includeThreads ? (job.includeArchived ? "active + archived" : "active only") : "skipped", false));
    infoEl.appendChild(kvRow("Format:", fmtLabel, false));
    infoEl.appendChild(kvRow("Attachments:", job.withFiles ? "saved next to each transcript" : "links only (not downloaded)", false));
    return;
  }
  infoEl.appendChild(kvRow("Channel ID:", job.channelId, true));
  if (job.kind === "filesOnly") {
    infoEl.appendChild(kvRow("Exporting:", "attached files only (no transcript)", false));
    return;
  }
  infoEl.appendChild(kvRow("Format:", fmtLabel, false));
  infoEl.appendChild(kvRow("Attachments:", job.withFiles ? "saved into files/" : "links only (not downloaded)", false));
  if (job.filters) infoEl.appendChild(kvRow("Filters:", "applied", false));
}

// Status text carries Discord-controlled names, so it is written as a text
// node and never parsed as HTML.
function setStatus(text, cls = "") {
  statusEl.className = "status " + cls;
  clearEl(statusEl);
  statusEl.appendChild(document.createTextNode(String(text == null ? "" : text)));
}

// Status line with highlighted fragments, built as DOM nodes. Each part is
// either a plain string or { tag?, className?, text }.
function setStatusParts(parts, cls = "") {
  statusEl.className = "status " + cls;
  clearEl(statusEl);
  for (const part of parts) {
    if (part && typeof part === "object") {
      const el = document.createElement(part.tag || "span");
      if (part.className) el.className = part.className;
      el.textContent = String(part.text == null ? "" : part.text);
      statusEl.appendChild(el);
    } else {
      statusEl.appendChild(document.createTextNode(String(part == null ? "" : part)));
    }
  }
}
function fail(text) { setStatus(text, "err"); bar.className = "bar"; }
function csvCell(v) { return '"' + String(v == null ? "" : v).split('"').join('""') + '"'; }

// --- Start (after consent) -------------------------------------------------
async function initPage() {
  await requireConsentUI({
    root: document.getElementById("consent"),
    checkbox: document.getElementById("consentOk"),
    button: document.getElementById("consentBtn"),
  });

  if (!(await hasConsent())) {
    fail("Data-use consent is required before exporting.");
    startBtn.disabled = true;
    return;
  }

  renderInfo();

  const missingTarget = job.kind === "server" ? !job.guildId : !job.channelId;
  if (missingTarget) {
    fail("No export target was provided. Open Discord, then launch this from the extension popup.");
    startBtn.disabled = true;
    return;
  }
  if (!fsaSupported) {
    setStatus("This browser can't save to a folder (the File System Access API is unavailable), so the export can't run here. Use Chrome on desktop.", "err");
    startBtn.disabled = true;
    return;
  }

  startBtn.addEventListener("click", async () => {
    if (!fsaSupported || missingTarget) return;

    // The folder picker MUST run inside this user gesture.
    let rootDir;
    try {
      rootDir = await window.showDirectoryPicker({ mode: "readwrite", id: "discord-export" });
    } catch (e) {
      if (e && e.name === "AbortError") { setStatus("Folder selection cancelled.", ""); return; }
      fail("Couldn't open the folder picker: " + (e && e.message ? e.message : e));
      return;
    }

    startBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = false;
    bar.className = "bar on";
    setStatus("Connecting\u2026");

    runStreaming(rootDir).catch((e) => {
      fail("Export failed: " + (e && e.message ? e.message : e));
    });
  });
}

initPage().catch((e) => fail(String((e && e.message) || e)));

async function runStreaming(rootDir) {
  let exportDir = null;       // the discord-<name>-<stamp> folder
  let unit = null;            // the channel/thread currently being written
  let finished = false;
  let totalMessages = 0, totalFiles = 0, totalFailed = 0;
  let unitsDone = 0;

  const port = chrome.runtime.connect({ name: "streamExport" });
  let userCancelled = false;

  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      userCancelled = true;
      cancelBtn.disabled = true;
      setStatus("Cancelling\u2026");
      try { port.disconnect(); } catch (_) {}
    });
  }

  // Strictly serialize handling so a unit is fully set up before its first
  // batch, and batches are written in arrival order.
  let chain = Promise.resolve();
  let fatal = null;
  function enqueue(fn) {
    chain = chain.then(fn).catch((e) => { if (!fatal) fatal = e; });
    return chain;
  }

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    enqueue(() => handle(msg));
  });
  port.onDisconnect.addListener(() => {
    enqueue(async () => {
      if (unit && unit.writable) {
        try { await unit.writable.close(); } catch (_) {}
      }
      unit = null;
      if (!finished) {
        const text = userCancelled
          ? "Export cancelled. Partial files may remain on disk."
          : "The background worker disconnected. The export may be incomplete — check Settings to resume server exports.";
        fail(text);
      }
    });
  });

  // Walk/create a nested path like "general [123]/threads" under the export
  // folder. "." and "" both mean the export folder itself.
  async function dirAt(relPath) {
    let dir = exportDir;
    if (!relPath || relPath === ".") return dir;
    for (const part of relPath.split("/")) {
      if (!part || part === ".") continue;
      dir = await dir.getDirectoryHandle(part, { create: true });
    }
    return dir;
  }

  async function handle(msg) {
    // Once something has gone wrong, keep acking so the worker isn't wedged.
    if (fatal) { ack(msg); return; }

    if (msg.type === "phase") { setStatus(msg.text || "Working\u2026"); return; }

    if (msg.type === "error") {
      fail(msg.error || "Export failed.");
      try { port.disconnect(); } catch (_) {}
      return;
    }

    if (msg.type === "exportStart") {
      exportDir = await rootDir.getDirectoryHandle(msg.rootName, { create: true });
      setStatusParts(["Saving to ", { className: "v", text: exportDir.name }, "\u2026"]);
      ack(msg);
      return;
    }

    if (msg.type === "unitStart") {
      unit = {
        label: msg.label || null,
        withFiles: !!msg.withFiles,
        localMap: { byId: {}, byUrl: {} },
        seenIds: new Set(),
        usedNames: new Set(),
        manifestRows: [],
        meta: msg.meta || {},
        fileOk: 0,
        fileFail: 0,
        wrote: 0,
        serializer: null,
        writable: null,
        filesDir: null,
      };

      if (msg.transcript && msg.path) {
        // Attachment hrefs are resolved relative to the transcript file, whose
        // folder is not always the export root, so derive the prefix per unit.
        const cut = msg.path.lastIndexOf("/");
        const transcriptDir = cut === -1 ? "." : msg.path.slice(0, cut);
        const filesPrefix =
          msg.withFiles && msg.filesPath != null ? relPath(transcriptDir, msg.filesPath) : "files";
        unit.serializer = makeSerializer(msg.format, unit.meta, msg.withFiles ? unit.localMap : null, null, filesPrefix);
        const slash = msg.path.lastIndexOf("/");
        const dir = await dirAt(slash === -1 ? "." : msg.path.slice(0, slash));
        const base = slash === -1 ? msg.path : msg.path.slice(slash + 1);
        const fh = await dir.getFileHandle(`${base}.${unit.serializer.ext}`, { create: true });
        unit.writable = await fh.createWritable();
        await unit.writable.write(unit.serializer.header);
      }
      if (msg.withFiles && msg.filesPath != null) unit.filesDir = await dirAt(msg.filesPath);

      ack(msg);
      return;
    }

    if (msg.type === "batch") {
      try {
        const messages = msg.messages || [];
        // Files first, so links in the rows resolve to the local copies.
        if (unit.filesDir) await saveBatchFiles(messages);
        if (unit.writable) {
          let chunk = "";
          for (const m of messages) chunk += unit.serializer.row(m);
          if (chunk) await unit.writable.write(chunk);
        }
        unit.wrote += messages.length;
        showProgress();
      } finally {
        ack(msg); // release the next batch
      }
      return;
    }

    if (msg.type === "unitEnd") {
      let files = 0, failed = 0;
      try {
        if (unit.writable) {
          await unit.writable.write(unit.serializer.footer());
          await unit.writable.close();
        }
        if (unit.filesDir && unit.manifestRows.length) await writeManifest(unit);
        files = unit.fileOk;
        failed = unit.fileFail;
        totalMessages += unit.wrote;
        totalFiles += unit.fileOk;
        totalFailed += unit.fileFail;
        unitsDone++;
      } finally {
        unit = null;
        // The ack carries the counts the worker needs for its index files.
        port.postMessage({ action: "ack", ackId: msg.ackId, files, failed });
      }
      return;
    }

    if (msg.type === "extraFile") {
      const slash = msg.path.lastIndexOf("/");
      const dir = await dirAt(slash === -1 ? "." : msg.path.slice(0, slash));
      const name = slash === -1 ? msg.path : msg.path.slice(slash + 1);
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(msg.content);
      await w.close();
      ack(msg);
      return;
    }

    if (msg.type === "progress") {
      if (msg.text) setStatus(msg.text);
      else showProgress(msg.scanned);
      return;
    }

    if (msg.type === "unitProgress") {
      const count = msg.count || 0;
      const total = msg.total || 0;
      const pct = total ? Math.round((count / total) * 100) : 0;
      if (bar) {
        bar.className = "bar on progress";
        const inner = bar.querySelector("i");
        if (inner) inner.style.width = `${pct}%`;
      }
      if (progressLabel) progressLabel.textContent = total ? `${count}/${total} channels (${pct}%)` : "";
      setStatusParts([
        msg.text || "Working\u2026",
        " ",
        { className: "frac", text: total ? `(${count}/${total})` : "" },
      ]);
      return;
    }

    if (msg.type === "done") {
      await finalize(msg);
      return;
    }
  }

  function ack(msg) {
    if (msg && msg.ackId != null) port.postMessage({ action: "ack", ackId: msg.ackId });
  }

  function showProgress() {
    const running = totalMessages + (unit ? unit.wrote : 0);
    const parts = [{ className: "count", text: running.toLocaleString() }, " messages saved"];
    const files = totalFiles + (unit ? unit.fileOk : 0);
    const failedN = totalFailed + (unit ? unit.fileFail : 0);
    if (files || failedN) {
      parts.push(" ");
      parts.push({ className: "frac", text: "\u00B7 " + files + " files" + (failedN ? ", " + failedN + " failed" : "") });
    }
    if (unit && unit.label) {
      parts.push(" ");
      parts.push({ className: "frac", text: "\u00B7 " + unit.label });
    }
    setStatusParts(parts);
  }

  // Unique on-disk filename within this unit's files folder.
  function uniquify(name) {
    const key = (n) => n.toLowerCase();
    if (!unit.usedNames.has(key(name))) { unit.usedNames.add(key(name)); return name; }
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let n = 2, candidate;
    do { candidate = `${base} (${n})${ext}`; n++; } while (unit.usedNames.has(key(candidate)));
    unit.usedNames.add(key(candidate));
    return candidate;
  }

  async function saveBatchFiles(messages) {
    for (const m of messages) {
      if (!Array.isArray(m.attachments)) continue;
      for (const a of m.attachments) {
        if (!a || !a.url) continue;
        if (a.id) { if (unit.seenIds.has(a.id)) continue; unit.seenIds.add(a.id); }
        const name = uniquify(sanitizeName(a.filename || a.id || "file"));
        const ok = await saveOneFile(a.url, name);
        if (ok) {
          unit.fileOk++;
          if (a.id) unit.localMap.byId[a.id] = name;
          unit.localMap.byUrl[a.url] = name;
        } else {
          unit.fileFail++;
        }
        const author = m.author || {};
        unit.manifestRows.push({
          name, originalName: a.filename || "", authorName: author.global_name || author.username || "",
          authorId: author.id || "", timestamp: m.timestamp || "", messageId: m.id || "",
          size: typeof a.size === "number" ? a.size : "", contentType: a.content_type || "",
          url: a.url, ok,
        });
      }
    }
  }

  // Stream one attachment straight to disk (no full in-memory buffering). CDN
  // URLs are signed & public; host_permissions let us fetch them cross-origin.
  // On 404, ask Discord to refresh expired CDN URLs and retry once.
  async function refreshAttachmentUrl(url) {
    try {
      const res = await chrome.runtime.sendMessage({ action: "refreshAttachmentUrls", urls: [url] });
      if (res?.ok && res.map?.[url]) return res.map[url];
    } catch (_) {}
    return null;
  }

  async function saveOneFile(url, name) {
    try {
      const safe = safeUrl(url);
      if (!safe) return false;
      let resp = await fetch(safe);
      if (resp && resp.status === 404) {
        const refreshed = await refreshAttachmentUrl(url);
        if (refreshed) {
          const safeRefreshed = safeUrl(refreshed);
          if (safeRefreshed) resp = await fetch(safeRefreshed);
        }
      }
      if (!resp || !resp.ok || !resp.body) return false;
      const fh = await unit.filesDir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await resp.body.pipeTo(w); // pipeTo closes the writable on success
      return true;
    } catch (_) {
      return false;
    }
  }

  async function writeManifest(u) {
    const header = ["saved_filename", "original_filename", "sender", "sender_id", "sent_at", "message_id", "message_link", "size_bytes", "content_type", "downloaded", "url"];
    const guild = (u.meta && u.meta.guildId) || "@me";
    const base = "https://discord.com/channels/" + guild + "/" + ((u.meta && u.meta.id) || "") + "/";
    const lines = [header.map(csvCell).join(",")];
    for (const r of u.manifestRows) {
      const link = r.messageId ? base + r.messageId : "";
      lines.push([
        r.name, r.originalName, r.authorName, r.authorId, r.timestamp, r.messageId, link,
        r.size, r.contentType, r.ok ? "yes" : "no", r.url,
      ].map(csvCell).join(","));
    }
    const fh = await u.filesDir.getFileHandle("index.csv", { create: true });
    const w = await fh.createWritable();
    await w.write("\uFEFF" + lines.join("\r\n"));
    await w.close();
  }

  async function finalize(msg) {
    if (finished) return;
    if (fatal) {
      fail("Export failed: " + (fatal.message || fatal));
      try { if (unit && unit.writable) await unit.writable.close(); } catch (_) {}
      try { port.disconnect(); } catch (_) {}
      return;
    }
    finished = true;
    bar.className = "bar";

    const parts = ["Done \u2014 saved "];
    if (msg.kind === "server") {
      parts.push({ tag: "b", text: String(msg.channels || 0) });
      parts.push(" channel" + (msg.channels === 1 ? "" : "s") + ", ");
      parts.push({ tag: "b", text: String(msg.threads || 0) });
      parts.push(" thread" + (msg.threads === 1 ? "" : "s") + ", ");
    }
    if (msg.kind !== "filesOnly") {
      parts.push({ tag: "b", text: totalMessages.toLocaleString() });
      parts.push(" message" + (totalMessages === 1 ? "" : "s"));
    }
    if (totalFiles || totalFailed || msg.kind === "filesOnly") {
      parts.push(msg.kind === "filesOnly" ? "" : " and ");
      parts.push({ tag: "b", text: String(totalFiles) });
      parts.push(" file" + (totalFiles === 1 ? "" : "s"));
      if (totalFailed) parts.push(` (${totalFailed} couldn't be downloaded)`);
    }
    parts.push(" to ");
    parts.push({ className: "v", text: exportDir ? exportDir.name : "the chosen folder" });
    parts.push(msg.kind === "server" ? ". Open index.html to browse. You can close this tab." : ". You can close this tab.");
    setStatusParts(parts, "done");

    const keep = document.getElementById("keepNote");
    if (keep) keep.textContent = "Export complete \u2014 it's safe to close this tab.";
    try { port.disconnect(); } catch (_) {}
  }

  // Kick off the job.
  port.postMessage({
    action: "start",
    kind: job.kind,
    channelId: job.channelId,
    guildId: job.guildId,
    channelIds: job.channelIds,
    format: job.format,
    withFiles: job.withFiles,
    includeThreads: job.includeThreads,
    includeArchived: job.includeArchived,
    resume: job.resume,
    filters: job.filters,
  });
}
