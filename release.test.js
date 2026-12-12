// package.json and server.json must agree, or the release workflow publishes a registry entry for the wrong npm package or version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));

test("server.json matches package.json", () => {
  const pkg = read("./package.json");
  const server = read("./server.json");
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  assert.ok(server.description.length <= 100, "the registry allows at most 100 characters");
  assert.deepEqual(server.packages.map((p) => [p.registryType, p.identifier, p.version]), [["npm", pkg.name, pkg.version]]);
});

test("package-lock.json has the same version, and every runtime file is published", () => {
  const pkg = read("./package.json");
  const lock = read("./package-lock.json");
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  const runtime = readdirSync(new URL(".", import.meta.url)).filter((f) => /\.(js|mjs)$/.test(f) && !/\.test\.js$/.test(f));
  assert.deepEqual(runtime.filter((f) => !pkg.files.includes(f)), []);
});
