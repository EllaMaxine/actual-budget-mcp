// Keeps @actual-app/api from uploading the whole budget file. Opening a local copy last uploaded 7 or more days ago
// starts a background upload (loot-core possiblyUpload). Actual's server refuses an API key at /upload-user-file
// (26.12 lets a key reach only sync, the file list, file info, download and user-get-key) with 401 token-not-found,
// which the library reads as an expired token and deletes the token it holds: every later sync then goes out without
// one and is refused as "unauthorized", a week after the copy was downloaded, with a key that still works. The MCP
// needs no full upload: its changes reach the server as sync messages, and a fresh snapshot of the file is the
// app's job. So before the budget is opened, the local copy of this budget is marked as uploaded today.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// today: the library's own format (date-fns yyyy-MM-dd, local time)
export const localDay = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Marks every local copy of the budget with this sync ID (metadata.json groupId) as uploaded today. Returns how many
// it changed. A folder that is not a budget, or cannot be read, is left alone: the library then decides as before.
export function holdUpload(dataDir, syncId, today = localDay(new Date())) {
  let changed = 0;
  let dirs;
  try {
    dirs = readdirSync(dataDir); // not only real folders: the library follows a symlinked budget folder too
  } catch {
    return 0; // no data folder yet: a first download sets lastUploaded itself
  }
  for (const d of dirs) {
    const file = join(dataDir, d, "metadata.json");
    try {
      const meta = JSON.parse(readFileSync(file, "utf8"));
      if (meta?.groupId !== syncId || meta.lastUploaded === today) continue;
      writeFileSync(file, JSON.stringify({ ...meta, lastUploaded: today }));
      changed++;
    } catch {
      // not a budget folder, or unreadable
    }
  }
  return changed;
}
