// Parse Discord's official data package (Messages/ folder layout).

function normalizeTimestamp(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (!s) return "";
  if (s.includes("T")) return s;
  // "2018-07-19 23:09:04" → ISO
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}+00:00`;
  return s;
}

function parseAttachmentsField(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  const s = String(raw).trim();
  if (!s) return [];
  const urls = s.split(/[\s,;]+/).filter((u) => u.startsWith("http"));
  return urls.map((url, i) => ({
    id: `pkg-${i}`,
    url,
    filename: url.split("/").pop()?.split("?")[0] || `file-${i}`,
  }));
}

export function normalizePackageMessage(raw, ownerName) {
  const id = raw.id ?? raw.ID;
  const content = raw.content ?? raw.Contents ?? "";
  const author = raw.author || {
    username: ownerName || "You",
    global_name: ownerName || "You",
  };
  return {
    id: String(id ?? ""),
    timestamp: normalizeTimestamp(raw.timestamp ?? raw.Timestamp),
    edited_timestamp: raw.edited_timestamp ?? raw.EditedTimestamp ?? null,
    content: String(content),
    author,
    attachments: parseAttachmentsField(raw.attachments ?? raw.Attachments),
    embeds: raw.embeds || [],
    type: raw.type ?? 0,
  };
}

async function getDir(parent, name) {
  try {
    return await parent.getDirectoryHandle(name);
  } catch (_) {
    return null;
  }
}

async function findMessagesDir(root) {
  for (const path of [
    ["Messages"],
    ["messages"],
    ["package", "Messages"],
    ["package", "messages"],
  ]) {
    let dir = root;
    for (const seg of path) {
      dir = await getDir(dir, seg);
      if (!dir) break;
    }
    if (dir) return dir;
  }
  return null;
}

async function readJsonFile(dirHandle, name) {
  try {
    const fh = await dirHandle.getFileHandle(name);
    const file = await fh.getFile();
    const text = await file.text();
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

async function listChannelDirs(messagesDir) {
  const channels = [];
  for await (const [name, handle] of messagesDir.entries()) {
    if (handle.kind !== "directory") continue;
  }
  // File System Access API: iterate via known index or manual listing
  return channels;
}

// Scan using Messages/index.json when present, else walk c* folders.
export async function scanPackageFolder(rootHandle) {
  const messagesDir = await findMessagesDir(rootHandle);
  if (!messagesDir) throw new Error("NO_MESSAGES");

  let ownerName = "You";
  const accountDir = await getDir(rootHandle, "Account") || await getDir(await getDir(rootHandle, "package"), "Account");
  if (accountDir) {
    const user = await readJsonFile(accountDir, "user.json");
    if (user) ownerName = user.global_name || user.username || ownerName;
  }

  const index = await readJsonFile(messagesDir, "index.json");
  const indexMap = {};
  if (Array.isArray(index)) {
    for (const row of index) {
      const id = row.id ?? row.channel_id ?? row.ChannelID;
      const name = row.name ?? row.channel_name ?? row.ChannelName;
      if (id) indexMap[String(id)] = name || String(id);
    }
  } else if (index && typeof index === "object") {
    for (const [k, v] of Object.entries(index)) {
      indexMap[k.replace(/^c/, "")] = typeof v === "string" ? v : v?.name || k;
    }
  }

  const channels = [];
  for await (const entry of messagesDir.values()) {
    if (entry.kind !== "directory") continue;
    const dirName = entry.name;
    const channelId = dirName.replace(/^c/, "");
    const channelJson = await readJsonFile(entry, "channel.json");
    const messagesJson = await readJsonFile(entry, "messages.json");
    const msgCount = Array.isArray(messagesJson) ? messagesJson.length : 0;
    if (!msgCount) continue;

    let name = indexMap[channelId] || channelJson?.name || channelJson?.channel_name;
    if (!name) name = `channel-${channelId}`;

    channels.push({
      dirName,
      channelId,
      name,
      guildId: channelJson?.guild_id ?? channelJson?.GuildID ?? null,
      messageCount: msgCount,
      handle: entry,
      ownerName,
    });
  }

  channels.sort((a, b) => a.name.localeCompare(b.name));
  return { ownerName, channels, messagesDir };
}

export async function readChannelMessages(channelEntry, ownerName) {
  const messagesJson = await readJsonFile(channelEntry.handle, "messages.json");
  if (!Array.isArray(messagesJson)) return [];
  const normalized = messagesJson.map((m) => normalizePackageMessage(m, ownerName));
  // Package messages are typically oldest-first; ensure chronological order.
  normalized.sort((a, b) => {
    const ta = Date.parse(a.timestamp) || 0;
    const tb = Date.parse(b.timestamp) || 0;
    return ta - tb;
  });
  return normalized;
}
