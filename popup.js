// Side panel — one export path, defaults in Settings, no duplicate controls.

import { requireConsentUI, revokeConsent } from "./consent.js";
import {
  loadPrefs, savePrefs, quickHintText, loadCheckpoint, clearCheckpoint,
  saveBotToken, getBotToken,
} from "./prefs.js";

const channelBox = document.getElementById("channelBox");
const sessionPill = document.getElementById("sessionPill");
const quickExportBtn = document.getElementById("quickExportBtn");
const quickHint = document.getElementById("quickHint");
const filesOnlyBtn = document.getElementById("filesOnlyBtn");
const statusEl = document.getElementById("status");
const bar = document.getElementById("bar");
const tabButtons = document.querySelectorAll(".tabs button");
const panels = document.querySelectorAll(".panel");

const checkpointBox = document.getElementById("checkpointBox");
const checkpointText = document.getElementById("checkpointText");
const resumeBtn = document.getElementById("resumeBtn");
const dismissCheckpointBtn = document.getElementById("dismissCheckpointBtn");

const dmLoadBtn = document.getElementById("dmLoadBtn");
const dmResult = document.getElementById("dmResult");
const dmlist = document.getElementById("dmlist");
const dmCount = document.getElementById("dmCount");

const scanBtn = document.getElementById("scanBtn");
const serverResult = document.getElementById("serverResult");
const chanlist = document.getElementById("chanlist");
const serverExportBtn = document.getElementById("serverExportBtn");
const selCount = document.getElementById("selCount");
const selAll = document.getElementById("selAll");
const selNone = document.getElementById("selNone");

const importOpenBtn = document.getElementById("importOpenBtn");
const prefFormat = document.getElementById("prefFormat");
const prefWithFiles = document.getElementById("prefWithFiles");
const prefThreads = document.getElementById("prefThreads");
const prefArchived = document.getElementById("prefArchived");
const prefUseBot = document.getElementById("prefUseBot");
const botTokenInput = document.getElementById("botTokenInput");
const saveBotBtn = document.getElementById("saveBotBtn");
const revokeBtn = document.getElementById("revokeBtn");
const privacyLink = document.getElementById("privacyLink");

let prefs = null;
let channelId = null;
let guildId = null;
let channelMeta = null;
let channelHint = null;
let busy = false;
let scanned = null;
let activeCheckpoint = null;
let activeTab = null;

function parseChannel(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== "discord.com") return null;
    const m = u.pathname.match(/^\/channels\/(@me|\d+)\/(\d+)/);
    if (!m) return null;
    return { scope: m[1], channelId: m[2] };
  } catch (_) {
    return null;
  }
}

function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function warnRow(text) {
  const d = document.createElement("div");
  d.className = "warnrow";
  d.textContent = text;
  return d;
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

function setStatus(text, cls = "") {
  statusEl.className = "status " + cls;
  clearEl(statusEl);
  statusEl.appendChild(document.createTextNode(String(text == null ? "" : text)));
}

function setStatusCount(count, text) {
  statusEl.className = "status ";
  clearEl(statusEl);
  const n = document.createElement("span");
  n.className = "count";
  n.textContent = String(count);
  statusEl.appendChild(n);
  statusEl.appendChild(document.createElement("br"));
  statusEl.appendChild(document.createTextNode(String(text == null ? "" : text)));
}

function setStatusFraction(text, count, total) {
  statusEl.className = "status ";
  clearEl(statusEl);
  statusEl.appendChild(document.createTextNode(String(text == null ? "" : text)));
  if (total) {
    const f = document.createElement("span");
    f.className = "frac";
    f.textContent = " (" + count + "/" + total + ")";
    statusEl.appendChild(f);
  }
}

function applyPrefsToUI() {
  if (!prefs) return;
  prefFormat.value = prefs.format;
  prefWithFiles.checked = prefs.withFiles;
  prefThreads.checked = prefs.includeThreads;
  prefArchived.checked = prefs.includeArchived;
  prefUseBot.checked = prefs.useBot;
  quickHint.textContent = quickHintText(prefs);
}

function exportFieldsBase() {
  return {
    format: prefs.format,
    withFiles: prefs.withFiles ? "1" : "0",
  };
}

async function refreshSessionPill() {
  const res = await chrome.runtime.sendMessage({ action: "sessionStatus" }).catch(() => null);
  if (!res?.ok) {
    sessionPill.className = "pill warn";
    sessionPill.textContent = "Session unknown";
    return;
  }
  if (res.connected) {
    sessionPill.className = "pill ok";
    sessionPill.textContent = res.mode === "bot" ? "Bot connected" : "Session ready";
  } else if (res.mode === "bot-missing") {
    sessionPill.className = "pill warn";
    sessionPill.textContent = "Add bot token";
  } else {
    sessionPill.className = "pill warn";
    sessionPill.textContent = "Open Discord tab";
  }
}

function renderChannelBox() {
  clearEl(channelBox);
  channelBox.className = "channel";
  if (channelMeta?.name) {
    const title = document.createElement("div");
    title.className = "name";
    title.textContent = channelMeta.guildId ? `#${channelMeta.name}` : channelMeta.name;
    channelBox.appendChild(title);
    channelBox.appendChild(kvRow("Type:", channelHint, false));
  } else {
    channelBox.appendChild(kvRow("Target:", channelHint, true));
  }
}

async function loadChannelInfo() {
  if (!channelId) return;
  const res = await chrome.runtime.sendMessage({ action: "getChannelInfo", channelId }).catch(() => null);
  if (res?.ok && res.meta) {
    channelMeta = res.meta;
    renderChannelBox();
  }
}

async function checkCheckpointBanner() {
  activeCheckpoint = await loadCheckpoint();
  if (!activeCheckpoint || !guildId || activeCheckpoint.guildId !== guildId) {
    checkpointBox.hidden = true;
    return;
  }
  const done = activeCheckpoint.doneUnits || 0;
  const total = activeCheckpoint.totalUnits || 0;
  const name = activeCheckpoint.guild?.name || "this server";
  checkpointText.textContent = `${name}: ${done}/${total} done — resume?`;
  checkpointBox.hidden = false;
}

async function init() {
  prefs = await loadPrefs();
  applyPrefsToUI();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const parsed = tab && tab.url ? parseChannel(tab.url) : null;
  if (!parsed) {
    channelBox.className = "channel warn";
    channelBox.textContent = "Open a Discord channel or DM in this tab, then reopen Distools.";
    quickExportBtn.disabled = true;
    filesOnlyBtn.disabled = true;
    await refreshSessionPill();
    return;
  }
  channelId = parsed.channelId;
  guildId = parsed.scope === "@me" ? null : parsed.scope;
  channelHint = guildId ? "Server channel" : "Direct message";
  renderChannelBox();
  quickExportBtn.disabled = false;
  filesOnlyBtn.disabled = false;
  scanBtn.disabled = !guildId;

  await refreshSessionPill();
  await loadChannelInfo();
  await checkCheckpointBanner();
}

function resetButtons() {
  busy = false;
  bar.className = "bar";
  quickExportBtn.disabled = !channelId;
  filesOnlyBtn.disabled = !channelId;
  scanBtn.disabled = !guildId;
  serverExportBtn.disabled = false;
  dmLoadBtn.disabled = false;
  scanBtn.textContent = "Scan this server";
  serverExportBtn.textContent = "Export selected";
  dmLoadBtn.textContent = "Load my DMs";
  dmlist.querySelectorAll("button").forEach((b) => { b.disabled = false; b.textContent = "Export"; });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.action !== "progress") return;
  const p = msg.payload || {};
  const text = p.text || "";
  if (p.phase === "error") { setStatus(text, "err"); resetButtons(); return; }
  if (p.phase === "done") { setStatus(text, "done"); resetButtons(); return; }
  if (p.phase === "fetch" && typeof p.count === "number") setStatusCount(Number(p.count), text);
  else if (p.phase === "server" && typeof p.total === "number") setStatusFraction(text, Number(p.count) || 0, Number(p.total));
  else setStatus(text || "Working\u2026");
});

function showTab(tab) {
  activeTab = tab;
  tabButtons.forEach((x) => x.classList.toggle("active", x.dataset.tab === tab));
  panels.forEach((p) => {
    p.classList.toggle("active", p.id === `panel-${tab}`);
  });
  if (!tab) setStatus("");
}

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (busy) return;
    const tab = btn.dataset.tab;
    showTab(activeTab === tab ? null : tab);
  });
});

function openExportTab(fields) {
  chrome.tabs.create({ url: chrome.runtime.getURL("export.html?" + new URLSearchParams(fields).toString()) });
}

function readFilters() {
  const val = (id) => (document.getElementById(id).value || "").trim();
  const f = {};
  const after = val("fAfter");
  const before = val("fBefore");
  const user = val("fUser");
  const contains = val("fText");
  if (after) f.after = after;
  if (before) f.before = before;
  if (user) f.user = user;
  if (contains) f.contains = contains;
  if (document.getElementById("fOnlyAttach").checked) f.onlyAttachments = true;
  return Object.keys(f).length ? f : null;
}

quickExportBtn.addEventListener("click", () => {
  if (!channelId || busy) return;
  const fields = {
    kind: "channel",
    channelId,
    ...exportFieldsBase(),
  };
  const f = readFilters();
  if (f) fields.filters = JSON.stringify(f);
  openExportTab(fields);
});

filesOnlyBtn.addEventListener("click", () => {
  if (!channelId || busy) return;
  openExportTab({ kind: "filesOnly", channelId });
});

resumeBtn.addEventListener("click", () => {
  if (!activeCheckpoint?.guildId) return;
  openExportTab({ kind: "server", guildId: activeCheckpoint.guildId, resume: "1" });
});

dismissCheckpointBtn.addEventListener("click", async () => {
  await clearCheckpoint();
  checkpointBox.hidden = true;
  activeCheckpoint = null;
});

importOpenBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("import.html") });
});

prefFormat.addEventListener("change", async () => {
  prefs = await savePrefs({ format: prefFormat.value });
  applyPrefsToUI();
});
prefWithFiles.addEventListener("change", async () => {
  prefs = await savePrefs({ withFiles: prefWithFiles.checked });
  applyPrefsToUI();
});
prefThreads.addEventListener("change", async () => {
  prefs = await savePrefs({ includeThreads: prefThreads.checked });
});
prefArchived.addEventListener("change", async () => {
  prefs = await savePrefs({ includeArchived: prefArchived.checked });
});
prefUseBot.addEventListener("change", async () => {
  prefs = await savePrefs({ useBot: prefUseBot.checked });
  applyPrefsToUI();
  await refreshSessionPill();
});

saveBotBtn.addEventListener("click", async () => {
  await saveBotToken(botTokenInput.value.trim());
  setStatus("Token saved for this session.", "done");
  await refreshSessionPill();
});

revokeBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ action: "revokeAll" });
  await revokeConsent();
  setStatus("Consent revoked. Reload to continue.", "done");
  await refreshSessionPill();
});

if (privacyLink) privacyLink.href = chrome.runtime.getURL("privacy-policy.html");

function updateSelCount() {
  const boxes = chanlist.querySelectorAll('input[type="checkbox"]');
  let n = 0;
  boxes.forEach((b) => { if (b.checked) n++; });
  selCount.textContent = `${n} selected`;
  serverExportBtn.disabled = busy || n === 0;
}

function renderChannelList(data) {
  scanned = data;
  clearEl(chanlist);
  const channels = data.channels || [];
  if (!channels.length) {
    chanlist.appendChild(warnRow("No readable channels found."));
    serverResult.style.display = "block";
    updateSelCount();
    return;
  }
  let lastCat = null;
  for (const c of channels) {
    const cat = c.category || "";
    if (cat !== lastCat) {
      lastCat = cat;
      const h = document.createElement("div");
      h.className = "cat";
      h.textContent = cat || "(no category)";
      chanlist.appendChild(h);
    }
    const row = document.createElement("label");
    row.className = "row";
    const nThreads = (c.activeThreads && c.activeThreads.length) || 0;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = String(c.id == null ? "" : c.id);
    box.checked = true;
    row.appendChild(box);
    const cn = document.createElement("span");
    cn.className = "cn";
    cn.textContent = String(c.name == null ? "" : c.name);
    row.appendChild(cn);
    const ct = document.createElement("span");
    ct.className = "ct";
    ct.textContent = String(c.typeLabel == null ? "" : c.typeLabel);
    row.appendChild(ct);
    if (nThreads) {
      const th = document.createElement("span");
      th.className = "th";
      th.textContent = nThreads + "\u2009\uD83E\uDDF5";
      row.appendChild(th);
    }
    chanlist.appendChild(row);
  }
  chanlist.querySelectorAll('input[type="checkbox"]').forEach((b) =>
    b.addEventListener("change", updateSelCount)
  );
  serverResult.style.display = "block";
  updateSelCount();
}

scanBtn.addEventListener("click", () => {
  if (!guildId || busy) return;
  busy = true;
  scanBtn.disabled = true;
  quickExportBtn.disabled = true;
  filesOnlyBtn.disabled = true;
  serverExportBtn.disabled = true;
  scanBtn.textContent = "Scanning\u2026";
  bar.className = "bar on";
  setStatus("Reading server\u2026");
  chrome.runtime.sendMessage({ action: "scanServer", guildId }, (res) => {
    if (chrome.runtime.lastError) { resetButtons(); return; }
    busy = false;
    bar.className = "bar";
    resetButtons();
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Couldn't read this server.", "err");
      return;
    }
    const total = (res.channels || []).length;
    setStatus(total ? `Found ${total} channels.` : "No readable channels found.");
    renderChannelList(res);
  });
});

selAll && selAll.addEventListener("click", () => {
  chanlist.querySelectorAll('input[type="checkbox"]').forEach((b) => (b.checked = true));
  updateSelCount();
});
selNone && selNone.addEventListener("click", () => {
  chanlist.querySelectorAll('input[type="checkbox"]').forEach((b) => (b.checked = false));
  updateSelCount();
});

serverExportBtn.addEventListener("click", () => {
  if (!guildId || busy || !scanned) return;
  const channelIds = [];
  chanlist.querySelectorAll('input[type="checkbox"]').forEach((b) => { if (b.checked) channelIds.push(b.value); });
  if (!channelIds.length) { setStatus("Select at least one channel.", "err"); return; }
  openExportTab({
    kind: "server",
    guildId,
    channelIds: JSON.stringify(channelIds),
    ...exportFieldsBase(),
    includeThreads: prefs.includeThreads ? "1" : "0",
    includeArchived: prefs.includeThreads && prefs.includeArchived ? "1" : "0",
  });
});

function renderDMList(dms) {
  clearEl(dmlist);
  if (!dms.length) {
    dmlist.appendChild(warnRow("No open DMs found."));
    dmResult.style.display = "block";
    dmCount.textContent = "0 conversations";
    return;
  }
  dmCount.textContent = `${dms.length} conversation${dms.length === 1 ? "" : "s"}`;
  for (const d of dms) {
    const row = document.createElement("div");
    row.className = "row";
    const btn = document.createElement("button");
    btn.textContent = "Export";
    btn.style.cssText = "width:auto; min-height:26px; font-size:11px; padding:2px 10px; flex:none;";
    btn.addEventListener("click", () => {
      openExportTab({ kind: "channel", channelId: d.id, ...exportFieldsBase() });
    });
    const name = document.createElement("span");
    name.className = "cn";
    name.textContent = d.label;
    const tag = document.createElement("span");
    tag.className = "ct";
    tag.textContent = d.typeLabel;
    row.appendChild(name);
    row.appendChild(tag);
    row.appendChild(btn);
    dmlist.appendChild(row);
  }
  dmResult.style.display = "block";
}

dmLoadBtn.addEventListener("click", () => {
  if (busy) return;
  busy = true;
  dmLoadBtn.disabled = true;
  quickExportBtn.disabled = true;
  filesOnlyBtn.disabled = true;
  scanBtn.disabled = true;
  serverExportBtn.disabled = true;
  dmLoadBtn.textContent = "Loading\u2026";
  bar.className = "bar on";
  setStatus("Reading your DMs\u2026");
  chrome.runtime.sendMessage({ action: "listDMs" }, (res) => {
    if (chrome.runtime.lastError) { resetButtons(); return; }
    busy = false;
    bar.className = "bar";
    resetButtons();
    if (!res || !res.ok) {
      setStatus((res && res.error) || "Couldn't read your DMs.", "err");
      return;
    }
    const dms = res.dms || [];
    setStatus(dms.length ? `Found ${dms.length} conversations.` : "No open DMs found.");
    renderDMList(dms);
  });
});

async function boot() {
  getBotToken().then((t) => { if (t) botTokenInput.value = t; });
  setStatus("Review the data-use notice to continue.");
  await requireConsentUI({
    root: document.getElementById("consent"),
    checkbox: document.getElementById("consentOk"),
    button: document.getElementById("consentBtn"),
  });
  await init();
  setStatus("");
}

boot().catch((e) => setStatus(String((e && e.message) || e), "err"));
