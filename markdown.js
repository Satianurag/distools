// ============================================================================
// Discord-flavored markdown renderer + mention/emoji/timestamp resolution.
//
// Why this exists: Discord renders messages with its own markdown dialect
// (bold/italic/underline/strikethrough/spoiler/code/quotes/headers/lists/masked
// links) and resolves <@id> / <#id> / <@&id> / <t:..> / <:emoji:id> from data
// that already ships inside each message payload. Rendering these locally gives
// an export that matches what the user saw in Discord \u2014 with ZERO extra API
// calls (see docs.discord.com blog \"How Discord Renders Rich Messages\", which
// uses the simple-markdown library this mirrors).
//
// Security: all user-controlled text is HTML-escaped. Formatting only ever
// inserts a fixed, safe set of tags. URLs are restricted to http(s)/discord
// schemes so nothing can inject javascript: or data: links.
// ============================================================================

export function esc(s) {
  return String(s == null ? "" : s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function safeUrl(u) {
  const s = String(u || "").trim();
  // Allow only web + a couple of Discord-native schemes; block javascript:, data:, etc.
  if (/^https?:\/\//i.test(s)) return s;
  if (/^discord:\/\//i.test(s)) return s;
  return null;
}

// ---- Mention context -------------------------------------------------------
// Build lookup maps from data available without extra requests. Each message
// carries `mentions` (resolved user objects) and `author`; server/DM scans can
// pass in role and channel names as `extra`.
export function buildMentionCtx(messages, extra) {
  const users = {};
  const roles = (extra && extra.roles) ? { ...extra.roles } : {};
  const channels = (extra && extra.channels) ? { ...extra.channels } : {};
  const addUser = (u) => {
    if (u && u.id) users[u.id] = u.global_name || u.username || ("User " + u.id);
  };
  for (const m of messages || []) {
    addUser(m.author);
    if (Array.isArray(m.mentions)) for (const u of m.mentions) addUser(u);
    if (m.referenced_message) {
      addUser(m.referenced_message.author);
      if (Array.isArray(m.referenced_message.mentions)) for (const u of m.referenced_message.mentions) addUser(u);
    }
    // Cross-channel mentions sometimes ship names inline.
    if (Array.isArray(m.mention_channels)) for (const c of m.mention_channels) { if (c && c.id) channels[c.id] = c.name || channels[c.id]; }
  }
  if (extra && extra.users) for (const id in extra.users) users[id] = extra.users[id];
  return { users, roles, channels };
}

// Return a ctx guaranteed to know THIS message's own mentions. In streaming
// exports we render each message before the whole history is known, so we fold
// the message's own resolved `mentions`/author into whatever base maps we have.
// Cheap and idempotent \u2014 for the in-memory path the base already covers these.
export function withMessageMentions(base, m) {
  base = base || { users: {}, roles: {}, channels: {} };
  const one = buildMentionCtx([m], { roles: base.roles, channels: base.channels });
  return {
    users: { ...(base.users || {}), ...one.users },
    roles: { ...(base.roles || {}), ...one.roles },
    channels: { ...(base.channels || {}), ...one.channels },
  };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function protector() {
  const store = [];
  // Per-render random sentinel: message text can never impersonate a
  // placeholder, even if it contains a literal NUL byte.
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  const tag = "\u0000" + rand + "\u0000";
  const re = new RegExp(escapeRe(tag) + "(\\d+)" + escapeRe(tag), "g");
  const put = (html) => {
    store.push(html);
    return tag + (store.length - 1) + tag;
  };
  const restore = (s) => s.replace(re, (_, i) => store[Number(i)]);
  return { put, restore };
}

// Discord timestamp styles: <t:unix:style>
function formatTimestamp(unix, style) {
  const ms = Number(unix) * 1000;
  const d = new Date(ms);
  if (isNaN(d)) return null;
  try {
    switch (style) {
      case "t": return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      case "T": return d.toLocaleTimeString("en-GB", { hour12: false });
      case "d": return d.toLocaleDateString("en-GB");
      case "D": return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      case "F": return d.toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
      case "R": return relativeTime(ms);
      case "f":
      default: return d.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
    }
  } catch (_) {
    return d.toLocaleString("en-GB", { hour12: false });
  }
}

function relativeTime(ms) {
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const units = [[31536e6, "year"], [2592e6, "month"], [864e5, "day"], [36e5, "hour"], [6e4, "minute"], [1e3, "second"]];
  for (const [u, name] of units) {
    if (abs >= u || name === "second") {
      const v = Math.round(diff / u);
      const n = Math.abs(v);
      const label = n + " " + name + (n === 1 ? "" : "s");
      return v <= 0 ? label + " ago" : "in " + label;
    }
  }
  return "now";
}

// Replace entities that live inside <...> (and @everyone/@here) with safe HTML
// placeholders BEFORE escaping, so their resolved names render as chips/links.
function protectEntities(text, ctx, put) {
  let s = text;

  // Code blocks first \u2014 their contents must never be interpreted.
  s = s.replace(/```(?:([a-zA-Z0-9+#.-]*)\n)?([\s\S]*?)```/g, (_, lang, code) => {
    return put('<pre class="code-block"><code>' + esc(code.replace(/\n$/, "")) + "</code></pre>");
  });
  // Inline code: `code` (double-backtick form allows a backtick inside).
  s = s.replace(/``([^`]+)``/g, (_, code) => put('<code class="code-inline">' + esc(code) + "</code>"));
  s = s.replace(/`([^`\n]+)`/g, (_, code) => put('<code class="code-inline">' + esc(code) + "</code>"));

  // Custom emoji: <:name:id> or <a:name:id> \u2192 tiny image from the CDN.
  s = s.replace(/<(a)?:(\w+):(\d+)>/g, (_, anim, name, id) => {
    const ext = anim ? "gif" : "webp";
    const url = "https://cdn.discordapp.com/emojis/" + id + "." + ext + "?size=48";
    return put('<img class="emoji" src="' + url + '" alt=":' + esc(name) + ':" title=":' + esc(name) + ':" loading="lazy">');
  });

  // Timestamps: <t:unix> or <t:unix:style>
  s = s.replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (m0, unix, style) => {
    const out = formatTimestamp(unix, style || "f");
    return out ? put('<span class="ts-token" title="' + esc(new Date(Number(unix) * 1000).toISOString()) + '">' + esc(out) + "</span>") : m0;
  });

  // User mentions: <@id> and <@!id>
  s = s.replace(/<@!?(\d+)>/g, (_, id) => {
    const name = ctx.users[id] || ("user " + id);
    return put('<span class="mention">@' + esc(name) + "</span>");
  });
  // Role mentions: <@&id>
  s = s.replace(/<@&(\d+)>/g, (_, id) => {
    const name = ctx.roles[id] || "role";
    return put('<span class="mention mention-role">@' + esc(name) + "</span>");
  });
  // Channel mentions: <#id>
  s = s.replace(/<#(\d+)>/g, (_, id) => {
    const name = ctx.channels[id] || "channel";
    return put('<span class="mention mention-channel">#' + esc(name) + "</span>");
  });
  // @everyone / @here
  s = s.replace(/@(everyone|here)/g, (_, w) => put('<span class="mention">@' + w + "</span>"));

  // Masked links [text](url) \u2014 url validated, text escaped.
  s = s.replace(/\[([^\]\n]+)\]\(\s*(<)?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (m0, txt, _lt, url) => {
    const safe = safeUrl(url);
    if (!safe) return m0;
    return put('<a href="' + esc(safe) + '" target="_blank" rel="noreferrer noopener">' + esc(txt) + "</a>");
  });
  // Bare autolinks: http(s)://\u2026  (trailing punctuation trimmed)
  s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<>]+)/g, (m0, pre, url) => {
    let trail = "";
    let u = url;
    const mt = u.match(/[.,;:!?)\]]+$/);
    if (mt) { trail = mt[0]; u = u.slice(0, -trail.length); }
    const safe = safeUrl(u);
    if (!safe) return m0;
    return pre + put('<a href="' + esc(safe) + '" target="_blank" rel="noreferrer noopener">' + esc(u) + "</a>") + trail;
  });

  return s;
}

// Inline emphasis on already-escaped text. Order matters (Discord dialect).
function inlineEmphasis(s) {
  // Spoilers
  s = s.replace(/\|\|([\s\S]+?)\|\|/g, '<span class="spoiler">$1</span>');
  // Bold+italic (***text***) before bold/italic so tags nest correctly
  s = s.replace(/\*\*\*([\s\S]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  // Bold
  s = s.replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
  // Underline
  s = s.replace(/__([\s\S]+?)__/g, "<u>$1</u>");
  // Strikethrough
  s = s.replace(/~~([\s\S]+?)~~/g, "<del>$1</del>");
  // Italic with * (avoid ** already consumed; single star not touching another star)
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
  // Italic with _ (word-boundary so snake_case isn't italicised)
  s = s.replace(/(^|[^\w_])_([^_\n]+?)_(?![\w_])/g, "$1<em>$2</em>");
  return s;
}

// Unescape a backslash-escaped markdown char so it renders literally.
function stripBackslashEscapes(s) {
  return s.replace(/\\([*_~`|\\>#\[\]()-])/g, "$1");
}

// Full renderer: returns an HTML string (may contain block elements).
export function renderMarkdown(text, ctx) {
  if (text == null || text === "") return "";
  ctx = ctx || { users: {}, roles: {}, channels: {} };
  const { put, restore } = protector();

  let s = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  s = protectEntities(s, ctx, put);
  s = esc(s);

  // Block-level, line-based. Group consecutive quotes/list items.
  const lines = s.split("\n");
  const out = [];
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (!para.length) return;
    out.push(inlineEmphasis(stripBackslashEscapes(para.join("<br>"))));
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // Triple-quote block: everything after ">>> " is quoted.
    if (/^&gt;&gt;&gt; /.test(line)) {
      flushPara();
      const rest = [line.replace(/^&gt;&gt;&gt; /, "")].concat(lines.slice(i + 1));
      out.push('<blockquote>' + inlineEmphasis(stripBackslashEscapes(rest.join("<br>"))) + "</blockquote>");
      break;
    }
    // Single-line quotes: consecutive "> " lines merge into one blockquote.
    if (/^&gt; ?/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^&gt; ?/.test(lines[i])) {
        buf.push(lines[i].replace(/^&gt; ?/, ""));
        i++;
      }
      out.push('<blockquote>' + inlineEmphasis(stripBackslashEscapes(buf.join("<br>"))) + "</blockquote>");
      continue;
    }
    // Headers (# ## ###) and subtext (-#)
    let mh;
    if ((mh = line.match(/^(#{1,3}) (.+)$/))) {
      flushPara();
      const lvl = mh[1].length;
      out.push("<h" + lvl + ' class="md-h">' + inlineEmphasis(stripBackslashEscapes(mh[2])) + "</h" + lvl + ">");
      i++; continue;
    }
    if ((mh = line.match(/^-# (.+)$/))) {
      flushPara();
      out.push('<div class="subtext">' + inlineEmphasis(stripBackslashEscapes(mh[1])) + "</div>");
      i++; continue;
    }
    // Lists: "- ", "* " bullets, or "1. " numbered. Group consecutive items.
    if (/^\s*([-*]) .+/.test(line) || /^\s*\d+\. .+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+\. /.test(line);
      const items = [];
      while (i < lines.length && (/^\s*([-*]) .+/.test(lines[i]) || /^\s*\d+\. .+/.test(lines[i]))) {
        const item = lines[i].replace(/^\s*(?:[-*]|\d+\.) /, "");
        items.push("<li>" + inlineEmphasis(stripBackslashEscapes(item)) + "</li>");
        i++;
      }
      out.push((ordered ? "<ol>" : "<ul>") + items.join("") + (ordered ? "</ol>" : "</ul>"));
      continue;
    }

    para.push(line);
    i++;
  }
  flushPara();

  return restore(out.join(""));
}

// Plain-text resolution (for TXT / cleanContent): mentions \u2192 @name, custom
// emoji \u2192 :name:, timestamps \u2192 readable, code/links kept as-is text.
export function resolveMentionsText(text, ctx) {
  if (text == null || text === "") return "";
  ctx = ctx || { users: {}, roles: {}, channels: {} };
  let s = String(text);
  s = s.replace(/<(a)?:(\w+):(\d+)>/g, (_, a, name) => ":" + name + ":");
  s = s.replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (m0, unix, style) => formatTimestamp(unix, style || "f") || m0);
  s = s.replace(/<@!?(\d+)>/g, (_, id) => "@" + (ctx.users[id] || ("user " + id)));
  s = s.replace(/<@&(\d+)>/g, (_, id) => "@" + (ctx.roles[id] || "role"));
  s = s.replace(/<#(\d+)>/g, (_, id) => "#" + (ctx.channels[id] || "channel"));
  return s;
}

// Render a message's reactions as compact chips. Reaction data ships inside the
// message payload (emoji + count), so this needs no extra requests. We do NOT
// fetch the list of reactors (that would be N extra calls per message).
export function renderReactions(m) {
  if (!m || !Array.isArray(m.reactions) || !m.reactions.length) return "";
  const chips = m.reactions.map((r) => {
    const e = r.emoji || {};
    let face;
    if (e.id) {
      const ext = e.animated ? "gif" : "webp";
      face = '<img class="emoji" src="https://cdn.discordapp.com/emojis/' + e.id + "." + ext + '?size=48" alt=":' + esc(e.name || "emoji") + ':" loading="lazy">';
    } else {
      face = esc(e.name || "\u2b50");
    }
    const count = r.count != null ? r.count : (r.count_details && r.count_details.normal) || 1;
    return '<span class="reaction">' + face + '<span class="rc">' + esc(count) + "</span></span>";
  });
  return '<div class="reactions">' + chips.join("") + "</div>";
}

// Plain-text reactions for TXT.
export function reactionsText(m) {
  if (!m || !Array.isArray(m.reactions) || !m.reactions.length) return "";
  return m.reactions
    .map((r) => {
      const e = r.emoji || {};
      const face = e.id ? ":" + (e.name || "emoji") + ":" : (e.name || "\u2b50");
      const count = r.count != null ? r.count : 1;
      return face + " " + count;
    })
    .join("  ");
}
