// ============================================================================
// Output builders. One functionality (export a channel) with three readable
// serializations. All user-controlled text is HTML-escaped to avoid injection.
// ============================================================================

import { renderMarkdown, buildMentionCtx, renderReactions, resolveMentionsText, reactionsText, withMessageMentions, safeUrl } from "./markdown.js";

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Version string for the export header, read from the manifest so it can never
// drift out of sync with the shipped version.
function exporterTag() {
  try {
    return "Distools v" + chrome.runtime.getManifest().version;
  } catch (_) {
    return "Distools";
  }
}

function authorName(a) {
  if (!a) return "Unknown";
  return a.global_name || a.username || (a.id ? `User ${a.id}` : "Unknown");
}

// Friendly display name for a DM (type 1) or group DM (type 3) channel object
// from GET /users/@me/channels. Group DMs may set an explicit name; otherwise
// we join the other participants' names.
export function dmLabel(ch) {
  if (!ch) return "Direct Message";
  if (ch.name) return ch.name;
  const recips = Array.isArray(ch.recipients) ? ch.recipients : [];
  const names = recips.map(authorName).filter(Boolean);
  if (ch.type === 3) {
    if (!names.length) return "Group DM";
    return names.length <= 3 ? names.join(", ") : names.slice(0, 3).join(", ") + ` +${names.length - 3}`;
  }
  return names[0] || "Direct Message";
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString("en-GB", { hour12: false });
}

// Resolve an attachment to the local filename it was saved as (only when the
// user exported "with files"). Keyed by attachment id first, then the CDN url
// as a fallback. Returns null for a transcript-only export, in which case
// callers keep the original (expiring) CDN url.
function localNameFor(a, localMap) {
  if (!localMap || !a) return null;
  if (a.id && localMap.byId && localMap.byId[a.id] != null) return localMap.byId[a.id];
  if (a.url && localMap.byUrl && localMap.byUrl[a.url] != null) return localMap.byUrl[a.url];
  return null;
}

// Build a relative href into the files/ subfolder. encodeURIComponent keeps the
// link valid for names with spaces, #, &, etc., while still resolving to the
// exact file on disk.
// Encode each path segment so spaces, #, [] etc. still resolve on disk.
function encRelDir(p) {
  return String(p || "").split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

// `filesPrefix` is the attachments folder *relative to the transcript file*.
// It is not always "files": a thread transcript is written to
// <channel>/threads/<thread>.html next to a "<thread> [files]" folder, so the
// prefix has to be supplied by the caller instead of hardcoded here.
function encPath(name, filesPrefix) {
  const dir = encRelDir(filesPrefix == null ? "files" : filesPrefix);
  return (dir ? dir + "/" : "") + encodeURIComponent(name);
}

// Unencoded equivalent, for the TXT and JSON outputs.
function rawPath(name, filesPrefix) {
  const dir = String(filesPrefix == null ? "files" : filesPrefix).replace(/^\.\/+/, "").replace(/\/+$/, "");
  return (dir && dir !== "." ? dir + "/" : "") + name;
}

// Local calendar day (exporter timezone, matching the displayed timestamps) as
// YYYY-MM-DD, used by the in-page date filter.
function localDay(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

// Minimal, safe subset of message content for TXT.
function plainContent(m, localMap, ctx, filesPrefix) {
  ctx = withMessageMentions(ctx, m);
  let c = resolveMentionsText(m.content || "", ctx);
  const extras = [];
  if (m.attachments?.length) {
    for (const a of m.attachments) {
      const localName = localNameFor(a, localMap);
      extras.push(`[attachment: ${a.filename || a.url}] ${localName ? rawPath(localName, filesPrefix) : a.url}`);
    }
  }
  if (m.embeds?.length) {
    for (const e of m.embeds) {
      const bits = [e.title, e.description, e.url].filter(Boolean).join(" - ");
      if (bits) extras.push(`[embed: ${bits}]`);
    }
  }
  if (m.sticker_items?.length) {
    for (const s of m.sticker_items) extras.push(`[sticker: ${s.name}]`);
  }
  const rx = reactionsText(m);
  if (rx) extras.push(`[reactions: ${rx}]`);
  if (!c && !extras.length && m.type !== 0 && m.type !== 19) {
    extras.push(`[system message type ${m.type}]`);
  }
  return [c, ...extras].filter(Boolean).join("\n");
}

// ---- JSON -----------------------------------------------------------------

// ---- TXT ------------------------------------------------------------------

// One message as TXT: [header line, indented body block, blank separator].
function txtMsgLines(m, localMap, ctx, filesPrefix) {
  const edited = m.edited_timestamp ? " (edited)" : "";
  const reply = m.referenced_message
    ? ` [reply to ${authorName(m.referenced_message.author)}]`
    : "";
  const header = `[${fmtDate(m.timestamp)}] ${authorName(m.author)}${reply}${edited}:`;
  const body = plainContent(m, localMap, ctx, filesPrefix);
  const bodyBlock = body ? body.split("\n").map((l) => "    " + l).join("\n") : "    ";
  return [header, bodyBlock, ""];
}

// ---- HTML (self-contained, readable, dark) --------------------------------
// One rendered message row (shared by the in-memory and streaming HTML paths).
function htmlMsgRow(m, localMap, ctx, filesPrefix) {
  ctx = withMessageMentions(ctx, m);
  const edited = m.edited_timestamp
    ? ' <span class="edited">(edited)</span>'
    : "";
  let reply = "";
  if (m.referenced_message) {
    const rm = m.referenced_message;
    reply = `<div class="reply">\u21B3 <b>${esc(authorName(rm.author))}</b> ${esc(resolveMentionsText(rm.content || "", ctx).slice(0, 140))}</div>`;
  }
  const content = m.content
    ? `<div class="content">${renderMarkdown(m.content, ctx)}</div>`
    : "";
  let attach = "";
  if (m.attachments?.length) {
    attach = `<div class="attachments">${m.attachments
      .map((a) => {
        const isImg = /\.(png|jpe?g|gif|webp)$/i.test(a.filename || "");
        const localName = localNameFor(a, localMap);
        // Remote attachment URLs are scheme-checked the same way message
        // links are, so a crafted attachment cannot inject javascript:/data:.
        const href = localName ? encPath(localName, filesPrefix) : esc(safeUrl(a.url) || "");
        return isImg
          ? `<a href="${href}" target="_blank" rel="noreferrer"><img src="${href}" alt="${esc(a.filename)}" loading="lazy"></a>`
          : `<a class="file" href="${href}" target="_blank" rel="noreferrer">\uD83D\uDCCE ${esc(a.filename || a.url)}</a>`;
      })
      .join("")}</div>`;
  }
  let embeds = "";
  if (m.embeds?.length) {
    embeds = m.embeds
      .map((e) => {
        const t = [e.title, e.description].filter(Boolean).map(esc).join("<br>");
        if (!t && !e.url) return "";
        const eUrl = safeUrl(e.url);
        const link = eUrl ? `<a href="${esc(eUrl)}" target="_blank" rel="noreferrer">${esc(eUrl)}</a>` : "";
        return `<div class="embed">${t}${t && link ? "<br>" : ""}${link}</div>`;
      })
      .join("");
  }
  let stickers = "";
  if (m.sticker_items?.length) {
    stickers = `<div class="sticker">${m.sticker_items.map((s) => "\uD83C\uDFF7\uFE0F " + esc(s.name)).join(", ")}</div>`;
  }
  let system = "";
  if (!content && !attach && !embeds && !stickers && m.type !== 0 && m.type !== 19) {
    system = `<div class="system">system message (type ${esc(m.type)})</div>`;
  }
  const reactions = renderReactions(m);
  const searchParts = [authorName(m.author), resolveMentionsText(m.content || "", ctx)];
  if (m.attachments?.length) for (const a of m.attachments) searchParts.push(a.filename || "");
  if (m.embeds?.length) for (const e of m.embeds) searchParts.push(e.title || "", e.description || "");
  if (m.sticker_items?.length) for (const s of m.sticker_items) searchParts.push(s.name || "");
  const dataText = esc(searchParts.join(" ").toLowerCase());
  const dataDay = esc(localDay(m.timestamp));
  return `<div class="msg" data-text="${dataText}" data-day="${dataDay}">
        <div class="meta"><span class="author">${esc(authorName(m.author))}</span><span class="ts">${esc(fmtDate(m.timestamp))}${edited}</span></div>
        ${reply}${content}${attach}${embeds}${stickers}${system}${reactions}
      </div>`;
}

// HTML document head through the open <main> tag. `initialCount` seeds the
// message counter; streaming passes 0 and the footer script recomputes it.
function htmlHead(meta, initialCount) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.name)} \u2014 Discord export</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; background:#191919; color:#fff; font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  header { position:sticky; top:0; background:#202020; border-bottom:1px solid rgba(255,255,255,.2); padding:16px 24px; }
  header h1 { margin:0 0 4px; font-size:20px; }
  header .sub { color:rgba(255,255,255,.65); font-size:14px; }
  main { max-width:900px; margin:0 auto; padding:24px; }
  .msg { padding:12px 0; border-bottom:1px solid rgba(255,255,255,.08); }
  .meta { display:flex; gap:12px; align-items:baseline; }
  .author { font-weight:600; color:#5E9FE8; }
  .ts { color:rgba(255,255,255,.5); font-size:13px; }
  .edited { color:rgba(255,255,255,.4); font-size:12px; }
  .content { margin-top:2px; white-space:pre-wrap; word-wrap:break-word; }
  .reply { margin:2px 0; padding-left:10px; border-left:2px solid rgba(255,255,255,.25); color:rgba(255,255,255,.65); font-size:14px; }
  .attachments { margin-top:6px; display:flex; flex-wrap:wrap; gap:8px; }
  .attachments img { max-width:360px; max-height:300px; border-radius:8px; display:block; }
  .file, .embed a { color:#5E9FE8; text-decoration:none; }
  .embed { margin-top:6px; padding:8px 12px; background:#202020; border-left:3px solid #5E9FE8; border-radius:6px; font-size:14px; }
  .sticker, .system { margin-top:4px; color:rgba(255,255,255,.5); font-style:italic; font-size:14px; }
  .content .emoji, .reaction .emoji { width:1.35em; height:1.35em; vertical-align:-0.3em; }
  .mention { background:rgba(88,101,242,.3); color:#c9cdfb; border-radius:4px; padding:0 2px; font-weight:500; }
  .mention-channel { color:#8ea1e1; }
  .spoiler { background:#111; color:transparent; border-radius:4px; padding:0 3px; cursor:pointer; }
  .spoiler:hover { color:#fff; }
  .code-inline { background:#2b2b2b; border-radius:4px; padding:1px 4px; font-family:Consolas,"Courier New",monospace; font-size:85%; }
  .code-block { background:#2b2b2b; border:1px solid rgba(255,255,255,.1); border-radius:6px; padding:10px 12px; overflow:auto; margin:6px 0; }
  .code-block code { font-family:Consolas,"Courier New",monospace; font-size:85%; white-space:pre; }
  blockquote { margin:4px 0; padding-left:10px; border-left:3px solid rgba(255,255,255,.3); color:rgba(255,255,255,.85); }
  .subtext { font-size:12px; color:rgba(255,255,255,.5); }
  .md-h { margin:6px 0 2px; line-height:1.3; }
  h1.md-h { font-size:20px; } h2.md-h { font-size:17px; } h3.md-h { font-size:15px; }
  .content ul, .content ol { margin:4px 0; padding-left:22px; }
  .ts-token { background:rgba(255,255,255,.08); border-radius:4px; padding:0 4px; }
  .reactions { margin-top:6px; display:flex; flex-wrap:wrap; gap:6px; }
  .reaction { display:inline-flex; align-items:center; gap:4px; background:#2b2b2b; border:1px solid rgba(255,255,255,.12); border-radius:10px; padding:2px 8px; font-size:13px; }
  .reaction .rc { color:rgba(255,255,255,.75); }
  .search { margin-top:10px; }
  .search > input { width:100%; max-width:900px; background:#191919; color:#fff; border:1px solid rgba(255,255,255,.25); border-radius:8px; padding:9px 12px; font-size:14px; }
  .search > input::placeholder { color:rgba(255,255,255,.4); }
  .daterow { margin-top:8px; display:flex; flex-wrap:wrap; gap:12px; align-items:center; color:rgba(255,255,255,.7); font-size:13px; }
  .daterow label { display:inline-flex; gap:6px; align-items:center; }
  .daterow input[type=date] { background:#191919; color:#fff; border:1px solid rgba(255,255,255,.25); border-radius:6px; padding:5px 8px; font-size:13px; color-scheme:dark; }
  .daterow button { background:#202020; color:#fff; border:1px solid rgba(255,255,255,.25); border-radius:6px; padding:5px 10px; font-size:13px; cursor:pointer; }
  .daterow button:hover { background:#2a2a2a; }
  .empty { color:rgba(255,255,255,.5); padding:24px 0; }
</style>
</head>
<body>
<header>
  <h1>#${esc(meta.name)}</h1>
  <div class="sub"><span id="msgcount">${initialCount == null ? 0 : initialCount}</span> messages \u00B7 channel ${esc(meta.id)}${meta.guildId ? " \u00B7 server " + esc(meta.guildId) : ""} \u00B7 exported ${esc(new Date().toLocaleString("en-GB", { hour12: false }))}</div>
  ${meta.topic ? `<div class="sub">${esc(meta.topic)}</div>` : ""}
  ${meta.filterSummary ? `<div class="sub">${esc(meta.filterSummary)}</div>` : ""}
  <div class="search">
    <input id="q" type="search" placeholder="Search messages\u2026" autocomplete="off" spellcheck="false">
    <div class="daterow">
      <label>From <input id="from" type="date"></label>
      <label>To <input id="to" type="date"></label>
      <button id="clear" type="button">Clear dates</button>
    </div>
  </div>
</header>
<main>
`;
}

// Build the whole HTML document in memory \u2014 a thin wrapper over the same
// streaming pieces, so there is exactly one HTML renderer.

// Close <main>, add the self-contained search script, end the document. The
// script recomputes the message count and toggles the empty-channel notice so
// the same tail works whether the rows were written in memory or streamed.
function htmlTail() {
  return `  <div class="empty" id="noneall" style="display:none">This channel has no messages.</div>
  <div class="empty" id="nomatch" style="display:none">No messages match your search.</div>
</main>
<script>
(function () {
  var q = document.getElementById("q");
  var fromEl = document.getElementById("from");
  var toEl = document.getElementById("to");
  var clearEl = document.getElementById("clear");
  var msgs = Array.prototype.slice.call(document.querySelectorAll(".msg"));
  var nomatch = document.getElementById("nomatch");
  var noneall = document.getElementById("noneall");
  var mc = document.getElementById("msgcount");
  if (mc) mc.textContent = String(msgs.length);
  if (noneall) noneall.style.display = msgs.length ? "none" : "block";
  var timer;
  function apply() {
    var term = q ? q.value.trim().toLowerCase() : "";
    var from = fromEl ? fromEl.value : "";
    var to = toEl ? toEl.value : "";
    var filtering = !!(term || from || to);
    var shown = 0;
    for (var i = 0; i < msgs.length; i++) {
      var day = msgs[i].getAttribute("data-day") || "";
      var hit = (!term || msgs[i].getAttribute("data-text").indexOf(term) !== -1)
        && (!from || (day && day >= from))
        && (!to || (day && day <= to));
      msgs[i].style.display = hit ? "" : "none";
      if (hit) shown++;
    }
    if (nomatch) nomatch.style.display = filtering && shown === 0 ? "block" : "none";
  }
  function debounced() { clearTimeout(timer); timer = setTimeout(apply, 120); }
  if (q) q.addEventListener("input", debounced);
  if (fromEl) fromEl.addEventListener("change", apply);
  if (toEl) toEl.addEventListener("change", apply);
  if (clearEl) clearEl.addEventListener("click", function () {
    if (fromEl) fromEl.value = "";
    if (toEl) toEl.value = "";
    apply();
  });
})();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Streaming serializers: emit output incrementally so a huge export never has
// to hold the whole transcript (or a giant blob) in memory. The folder-
// streaming export page writes header, then each row as batches arrive, then
// footer \u2014 straight to disk. This is now the only way output is produced.
//   const s = makeSerializer(format, meta, localMap, ctx)
//   write(s.header); for (const m of batch) write(s.row(m)); write(s.footer())
// `ctx` may be a partial mention map; each row folds in the message's own
// mentions, so names still resolve without the full history in memory.
// ---------------------------------------------------------------------------
export function makeSerializer(format, meta, localMap, ctx, filesPrefix) {
  ctx = ctx || { users: {}, roles: (meta && meta.roles) || {}, channels: (meta && meta.channels) || {} };
  if (filesPrefix == null) filesPrefix = "files";
  if (format === "json") return jsonSerializer(meta, localMap, ctx, filesPrefix);
  if (format === "txt") return txtSerializer(meta, localMap, ctx, filesPrefix);
  if (format === "csv") return csvSerializer(meta, localMap, ctx, filesPrefix);
  return htmlSerializer(meta, localMap, ctx, filesPrefix);
}

function htmlSerializer(meta, localMap, ctx, filesPrefix) {
  return {
    ext: "html",
    mimeType: "text/html",
    header: htmlHead(meta, 0),
    row: (m) => htmlMsgRow(m, localMap, ctx, filesPrefix) + "\n",
    footer: () => htmlTail(),
  };
}

function txtSerializer(meta, localMap, ctx, filesPrefix) {
  const head = [];
  head.push(`Channel: ${meta.name} (${meta.id})`);
  if (meta.guildId) head.push(`Server ID: ${meta.guildId}`);
  if (meta.topic) head.push(`Topic: ${meta.topic}`);
  head.push(`Exported: ${new Date().toLocaleString("en-GB", { hour12: false })}`);
  if (meta.filterSummary) head.push(meta.filterSummary);
  head.push("=".repeat(60));
  head.push("");
  let n = 0;
  return {
    ext: "txt",
    mimeType: "text/plain",
    header: head.join("\n") + "\n",
    row: (m) => { n++; return txtMsgLines(m, localMap, ctx, filesPrefix).join("\n") + "\n"; },
    footer: () => (n ? "" : "(This channel has no messages.)\n"),
  };
}

function jsonSerializer(meta, localMap, ctx, filesPrefix) {
  let n = 0;
  const header =
    "{\n" +
    `  "exportedAt": ${JSON.stringify(new Date().toISOString())},\n` +
    `  "exporter": ${JSON.stringify(exporterTag())},\n` +
    `  "channel": ${JSON.stringify(meta)},\n` +
    `  "filters": ${JSON.stringify((meta && meta.filterSummary) || null)},\n` +
    `  "messages": [`;
  return {
    ext: "json",
    mimeType: "application/json",
    header,
    row: (m) => {
      const s = (n ? "," : "") + "\n    " + JSON.stringify(m);
      n++;
      return s;
    },
    footer: () => {
      let f = "\n  ],\n" + `  "messageCount": ${n}`;
      if (localMap) {
        const localFiles = {};
        for (const id in localMap.byId) localFiles[id] = rawPath(localMap.byId[id], filesPrefix);
        f += ",\n" + `  "localFiles": ${JSON.stringify(localFiles)}`;
      }
      f += "\n}\n";
      return f;
    },
  };
}

function escCsv(v) {
  const s = String(v ?? "");
  if (/[,"\r\n]/.test(s)) return '"' + s.split('"').join('""') + '"';
  return s;
}

function attachmentsCsv(m, localMap, filesPrefix) {
  if (!m.attachments?.length) return "";
  return m.attachments
    .map((a) => {
      const local = localNameFor(a, localMap);
      return local ? rawPath(local, filesPrefix) : (a.filename || a.url || "");
    })
    .join("; ");
}

function csvSerializer(meta, localMap, ctx, filesPrefix) {
  const headerCols = [
    "message_id", "timestamp", "edited_timestamp", "author_id", "author_name",
    "content", "attachments", "reactions", "reply_author", "reply_content", "type",
  ];
  let n = 0;
  const metaLines = [
    "# channel: " + meta.name + " (" + meta.id + ")",
    meta.guildId ? "# server_id: " + meta.guildId : null,
    meta.topic ? "# topic: " + meta.topic : null,
    "# exported: " + new Date().toLocaleString("en-GB", { hour12: false }),
    meta.filterSummary ? "# " + meta.filterSummary : null,
  ].filter(Boolean);
  return {
    ext: "csv",
    mimeType: "text/csv",
    header: "\uFEFF" + metaLines.join("\r\n") + "\r\n" + headerCols.join(",") + "\r\n",
    row: (m) => {
      ctx = withMessageMentions(ctx, m);
      const reply = m.referenced_message;
      const cells = [
        m.id || "",
        m.timestamp || "",
        m.edited_timestamp || "",
        (m.author && m.author.id) || "",
        authorName(m.author),
        resolveMentionsText(m.content || "", ctx),
        attachmentsCsv(m, localMap, filesPrefix),
        reactionsText(m),
        reply ? authorName(reply.author) : "",
        reply ? resolveMentionsText(reply.content || "", ctx) : "",
        m.type != null ? String(m.type) : "",
      ];
      n++;
      return cells.map(escCsv).join(",") + "\r\n";
    },
    footer: () => (n ? "" : "(This channel has no messages.)\n"),
  };
}

// ============================================================================
// Whole-server export index (landing page + CSV). `rows` items look like:
//   { kind:"channel"|"thread", name, id, typeLabel, category, count, files,
//     status:"exported"|"empty"|"no access"|"not found"|"error", path }
// ============================================================================

// Encode a relative POSIX path segment-by-segment so spaces, #, [], etc. in
// channel/thread folder names resolve to the real file when opened locally.
function encRel(p) {
  return String(p || "").split("/").map(encodeURIComponent).join("/");
}

export function buildServerIndexCsv(guild, rows) {
  const header = ["kind", "name", "id", "type", "group", "messages", "files", "status", "path"];
  const cell = (v) => '"' + String(v == null ? "" : v).split('"').join('""') + '"';
  const lines = [header.map(cell).join(",")];
  for (const r of rows) {
    lines.push([r.kind, r.name, r.id, r.typeLabel, r.category, r.count, r.files, r.status, r.path].map(cell).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}

export function buildServerIndexHtml(guild, rows) {
  const chExported = rows.filter((r) => r.kind === "channel" && r.status === "exported").length;
  const thExported = rows.filter((r) => r.kind === "thread" && r.status === "exported").length;
  const msgTotal = rows.reduce((n, r) => n + (Number(r.count) || 0), 0);
  const fileTotal = rows.reduce((n, r) => n + (Number(r.files) || 0), 0);

  const body = rows
    .map((r) => {
      const isThread = r.kind === "thread";
      const name =
        r.status === "exported" && r.path
          ? `<a href="${encRel(r.path)}">${esc(r.name)}</a>`
          : `<span class="muted">${esc(r.name)}</span>`;
      const stat =
        r.status === "exported"
          ? `${r.count} msgs${r.files ? ` \u00B7 ${r.files} files` : ""}`
          : `<span class="tag ${r.status === "empty" ? "" : "warn"}">${esc(r.status)}</span>`;
      return `<tr class="${isThread ? "thread" : "chan"}">
        <td class="name">${isThread ? '<span class="br">\u21B3</span> ' : ""}<span class="badge">${esc(r.typeLabel)}</span> ${name}</td>
        <td class="group">${esc(r.category || "")}</td>
        <td class="num">${stat}</td>
      </tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(guild.name)} \u2014 Discord server export</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; background:#191919; color:#fff; font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  header { position:sticky; top:0; background:#202020; border-bottom:1px solid rgba(255,255,255,.2); padding:18px 24px; }
  header h1 { margin:0 0 4px; font-size:22px; }
  header .sub { color:rgba(255,255,255,.65); font-size:14px; }
  main { max-width:960px; margin:0 auto; padding:20px 24px 60px; }
  .search { margin:6px 0 14px; }
  .search input { width:100%; background:#191919; color:#fff; border:1px solid rgba(255,255,255,.25); border-radius:8px; padding:9px 12px; font-size:14px; }
  table { width:100%; border-collapse:collapse; }
  th, td { text-align:left; padding:9px 10px; border-bottom:1px solid rgba(255,255,255,.08); vertical-align:top; }
  th { color:rgba(255,255,255,.55); font-size:12px; text-transform:uppercase; letter-spacing:.04em; position:sticky; top:74px; background:#191919; }
  tr.thread .name { padding-left:22px; }
  tr.thread { background:rgba(255,255,255,.015); }
  td.name a { color:#5E9FE8; text-decoration:none; }
  td.name a:hover { text-decoration:underline; }
  .br { color:rgba(255,255,255,.35); }
  .badge { display:inline-block; font-size:11px; color:rgba(255,255,255,.6); border:1px solid rgba(255,255,255,.2); border-radius:5px; padding:0 6px; margin-right:6px; vertical-align:middle; }
  .group { color:rgba(255,255,255,.5); font-size:13px; white-space:nowrap; }
  .num { text-align:right; color:rgba(255,255,255,.7); font-size:13px; white-space:nowrap; }
  .muted { color:rgba(255,255,255,.4); }
  .tag { display:inline-block; font-size:12px; padding:0 6px; border-radius:5px; background:rgba(255,255,255,.08); color:rgba(255,255,255,.6); }
  .tag.warn { background:rgba(233,115,102,.15); color:#E9A197; }
  .empty { color:rgba(255,255,255,.5); padding:24px 0; }
</style>
</head>
<body>
<header>
  <h1>${esc(guild.name)}</h1>
  <div class="sub">${chExported} channels \u00B7 ${thExported} threads \u00B7 ${msgTotal} messages${fileTotal ? ` \u00B7 ${fileTotal} files` : ""} \u00B7 exported ${esc(new Date().toLocaleString("en-GB", { hour12: false }))}</div>
</header>
<main>
  <div class="search"><input id="q" type="search" placeholder="Filter channels & threads\u2026" autocomplete="off" spellcheck="false"></div>
  <table>
    <thead><tr><th>Channel / Thread</th><th>Category</th><th>Messages</th></tr></thead>
    <tbody id="rows">
      ${rows.length ? body : '<tr><td colspan="3" class="empty">Nothing was exported.</td></tr>'}
    </tbody>
  </table>
  <div class="empty" id="nomatch" style="display:none">No channels match your filter.</div>
</main>
<script>
(function () {
  var q = document.getElementById("q");
  var rows = Array.prototype.slice.call(document.querySelectorAll("#rows tr"));
  var nomatch = document.getElementById("nomatch");
  var timer;
  function apply() {
    var term = q.value.trim().toLowerCase();
    var shown = 0;
    for (var i = 0; i < rows.length; i++) {
      var hit = !term || rows[i].textContent.toLowerCase().indexOf(term) !== -1;
      rows[i].style.display = hit ? "" : "none";
      if (hit) shown++;
    }
    if (nomatch) nomatch.style.display = term && shown === 0 ? "block" : "none";
  }
  q.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(apply, 120); });
})();
</script>
</body>
</html>`;
}
