// package.json and server.json must agree, or the release workflow publishes a registry entry for the wrong npm package or version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));

test("server.json matches package.json", () => {
  const pkg = read("./package.json");
  const server = read("./server.json");
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  assert.ok(server.description.length <= 100, "the registry allows at most 100 characters");
  assert.deepEqual(server.packages.map((p) => [p.registryType, p.identifier, p.version]), [["npm", pkg.name, pkg.version]]);
});
