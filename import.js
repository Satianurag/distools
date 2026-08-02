// Convert Discord's official data package to readable exports.

import { scanPackageFolder, readChannelMessages } from "./package-parser.js";
import { makeSerializer } from "./formats.js";
import { loadPrefs } from "./prefs.js";

const infoEl = document.getElementById("info");
const pickPkgBtn = document.getElementById("pickPkgBtn");
const convertBtn = document.getElementById("convertBtn");
const importFormat = document.getElementById("importFormat");
const importAll = document.getElementById("importAll");
const chanPick = document.getElementById("chanPick");
const statusEl = document.getElementById("status");
const bar = document.getElementById("bar");
const progressLabel = document.getElementById("progressLabel");

let packageRoot = null;
let scanResult = null;

function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }

function setStatus(text, cls = "") {
  statusEl.className = "status " + cls;
  clearEl(statusEl);
  statusEl.appendChild(document.createTextNode(String(text ?? "")));
}

function setProgress(pct, label) {
  bar.className = "bar on progress";
  bar.querySelector("i").style.width = `${Math.min(100, Math.max(0, pct))}%`;
  progressLabel.textContent = label || "";
}

function renderChannelPick(channels) {
  clearEl(chanPick);
  for (const c of channels) {
    const row = document.createElement("label");
    row.className = "row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = c.channelId;
    box.checked = true;
    box.dataset.dir = c.dirName;
    row.appendChild(box);
    const cn = document.createElement("span");
    cn.className = "cn";
    cn.textContent = `${c.name} (${c.messageCount} msgs)`;
    row.appendChild(cn);
    chanPick.appendChild(row);
  }
  chanPick.hidden = false;
}

pickPkgBtn.addEventListener("click", async () => {
  if (typeof window.showDirectoryPicker !== "function") {
    setStatus("Folder picker unavailable. Use Chrome on desktop.", "err");
    return;
  }
  try {
    packageRoot = await window.showDirectoryPicker({ id: "discord-package" });
    setStatus("Scanning package…");
    bar.className = "bar on";
    scanResult = await scanPackageFolder(packageRoot);
    clearEl(infoEl);
    infoEl.className = "channel";
    const title = document.createElement("div");
    title.className = "name";
    title.textContent = `${scanResult.channels.length} channels found`;
    infoEl.appendChild(title);
    infoEl.appendChild(document.createTextNode(` Owner: ${scanResult.ownerName}`));
    renderChannelPick(scanResult.channels);
    convertBtn.disabled = false;
    bar.className = "bar";
    setStatus("Ready to convert.", "done");
  } catch (e) {
    if (e?.name === "AbortError") return;
    const msg = e?.message === "NO_MESSAGES"
      ? "No Messages folder found. Extract Discord's ZIP and pick the folder that contains Messages/."
      : (e?.message || String(e));
    setStatus(msg, "err");
    bar.className = "bar";
  }
});

importAll.addEventListener("change", () => {
  chanPick.hidden = importAll.checked;
});

convertBtn.addEventListener("click", async () => {
  if (!scanResult?.channels?.length) return;
  let targets = scanResult.channels;
  if (!importAll.checked) {
    const ids = new Set();
    chanPick.querySelectorAll('input[type="checkbox"]:checked').forEach((b) => ids.add(b.value));
    targets = scanResult.channels.filter((c) => ids.has(c.channelId));
  }
  if (!targets.length) {
    setStatus("Select at least one channel.", "err");
    return;
  }

  let outRoot;
  try {
    outRoot = await window.showDirectoryPicker({ mode: "readwrite", id: "discord-import-out" });
  } catch (e) {
    if (e?.name !== "AbortError") setStatus("Couldn't open output folder.", "err");
    return;
  }

  const format = importFormat.value;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const outDir = await outRoot.getDirectoryHandle(`discord-package-${stamp}`, { create: true });
  const total = targets.length;
  let done = 0;

  convertBtn.disabled = true;
  pickPkgBtn.disabled = true;

  for (const ch of targets) {
    setProgress((done / total) * 100, `Converting ${ch.name}… (${done}/${total})`);
    try {
      const messages = await readChannelMessages(ch, scanResult.ownerName);
      const meta = {
        id: ch.channelId,
        name: ch.name,
        guildId: ch.guildId,
        topic: "Imported from Discord data package",
      };
      const serializer = makeSerializer(format, meta, null, null, "files");
      const safeName = ch.name.replace(/[^\w\-\u00C0-\uFFFF ]+/g, "_").slice(0, 50).trim() || ch.channelId;
      const fileName = `${safeName} [${ch.channelId}].${serializer.ext}`;
      const fh = await outDir.getFileHandle(fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(serializer.header);
      for (const m of messages) await w.write(serializer.row(m));
      await w.write(serializer.footer());
      await w.close();
    } catch (e) {
      setStatus(`Failed on ${ch.name}: ${e?.message || e}`, "err");
    }
    done++;
  }

  setProgress(100, "Done");
  setStatus(`Converted ${done} channel${done === 1 ? "" : "s"} to ${format.toUpperCase()}.`, "done");
  convertBtn.disabled = false;
  pickPkgBtn.disabled = false;
});

loadPrefs().then((p) => {
  if (p?.format) importFormat.value = p.format === "csv" ? "csv" : p.format;
});
