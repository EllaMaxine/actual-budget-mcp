import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdUpload, localDay } from "./upload.js";

const budget = (dir, id, meta) => {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "metadata.json"), JSON.stringify(meta));
};
const read = (dir, id) => JSON.parse(readFileSync(join(dir, id, "metadata.json"), "utf8"));

test("the local copy of this budget is marked uploaded today, so opening it starts no upload that drops an API key", () => {
  const dir = mkdtempSync(join(tmpdir(), "abm-upload-"));
  budget(dir, "0436cc0f", { id: "0436cc0f", groupId: "sync-1", cloudFileId: "f1", lastUploaded: "2026-12-01", budgetName: "Mine" });
  budget(dir, "other", { id: "other", groupId: "sync-2", lastUploaded: "2026-11-01" });
  mkdirSync(join(dir, "not-a-budget"));
  writeFileSync(join(dir, "global-store.json"), "{}");

  assert.equal(holdUpload(dir, "sync-1", "2026-12-12"), 1);
  assert.deepEqual(read(dir, "0436cc0f"), { id: "0436cc0f", groupId: "sync-1", cloudFileId: "f1", lastUploaded: "2026-12-12", budgetName: "Mine" });
  assert.equal(read(dir, "other").lastUploaded, "2026-11-01"); // another budget's copy is not touched
  assert.equal(holdUpload(dir, "sync-1", "2026-12-12"), 0); // already today: not rewritten
  rmSync(dir, { recursive: true, force: true });
});

test("no data folder yet is nothing to do; the day is the library's yyyy-MM-dd in local time", () => {
  assert.equal(holdUpload(join(tmpdir(), "abm-upload-missing-folder"), "s"), 0);
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("a budget folder that is a symlink is marked too: the library follows it", () => {
  const dir = mkdtempSync(join(tmpdir(), "abm-upload-"));
  const elsewhere = mkdtempSync(join(tmpdir(), "abm-upload-target-"));
  budget(elsewhere, "real", { id: "linked", groupId: "sync-1", lastUploaded: "2026-12-01" });
  symlinkSync(join(elsewhere, "real"), join(dir, "linked"));
  assert.equal(holdUpload(dir, "sync-1", "2026-12-12"), 1);
  assert.equal(read(elsewhere, "real").lastUploaded, "2026-12-12");
  rmSync(dir, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});
