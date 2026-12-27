import assert from "node:assert/strict";
import test from "node:test";
import { checkUpstream, plan } from "../scripts/check-upstream.mjs";

const now = new Date("2027-03-01T00:00:00Z");
const daysAgo = (days) => new Date(now - days * 86_400_000).toISOString();

// In-memory GitHub and npm: records dispatches and stores the state file.
function fakeServices({ version = "0.43.0", assets, state, fail } = {}) {
  const world = { state, dispatches: [], writes: 0, enabled: 0 };
  let tree;
  const reply = (status, body = "") => new Response(status === 204 ? null : JSON.stringify(body), { status });
  world.fetch = async (url, { method = "GET", body } = {}) => {
    const data = body && JSON.parse(body);
    if (url.startsWith("https://registry.npmjs.org/")) return reply(200, { version });
    const path = url.replace("https://api.github.com/repos/o/r", "");
    if (fail?.(method, path)) return reply(500, "boom");
    if (path.endsWith("/enable")) { world.enabled += 1; return reply(204); }
    if (path === `/releases/tags/v${version}`) return assets ? reply(200, { assets: assets.map((name) => ({ name })) }) : reply(404);
    if (method === "GET" && path === "/contents/state.json?ref=automation-state") {
      return world.state ? reply(200, { sha: "s", content: Buffer.from(JSON.stringify(world.state)).toString("base64") }) : reply(404);
    }
    if (method === "PUT" && path === "/contents/state.json") {
      assert.equal(data.branch, "automation-state");
      world.state = JSON.parse(Buffer.from(data.content, "base64")); world.writes += 1; return reply(200, {});
    }
    if (path === "/git/trees") { tree = JSON.parse(data.tree[0].content); return reply(201, { sha: "t" }); }
    if (path === "/git/commits") { assert.deepEqual(data.parents, []); return reply(201, { sha: "c" }); }
    if (path === "/git/refs") { assert.equal(data.ref, "refs/heads/automation-state"); world.state = tree; world.writes += 1; return reply(201, {}); }
    if (path === "/actions/workflows/publish-intel.yml/dispatches") { world.dispatches.push(data); return reply(204); }
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
  world.run = () => checkUpstream({ repository: "o/r", token: "t", ref: "main", fetch: world.fetch, now, log() {} });
  return world;
}

test("builds a new version exactly once, even if the build never publishes", async () => {
  const world = fakeServices();
  await world.run();
  await world.run();
  assert.deepEqual(world.dispatches, [{ ref: "main", inputs: { lancedb_version: "0.43.0" } }]);
  assert.equal(world.state.status, "attempted");
  assert.equal(world.writes, 1);
  assert.equal(world.enabled, 2);
});

test("builds the next version after a failed one", async () => {
  const world = fakeServices({ state: { version: "0.42.9", status: "attempted", updatedAt: daysAgo(1) } });
  await world.run();
  assert.equal(world.dispatches.length, 1);
  assert.equal(world.state.version, "0.43.0");
});

test("does not build a published version", async () => {
  const world = fakeServices({ assets: ["lancedb.darwin-x64.node"] });
  await world.run();
  assert.equal(world.dispatches.length, 0);
  assert.equal(world.state.status, "published");
});

test("treats a release without the binary as missing", async () => {
  const world = fakeServices({ assets: ["SHA256SUMS"] });
  await world.run();
  assert.equal(world.dispatches.length, 1);
});

test("rejects prereleases", async () => {
  const world = fakeServices({ version: "0.43.0-beta.1" });
  await assert.rejects(world.run(), /Not a stable version/);
  assert.equal(world.dispatches.length, 0);
});

test("does not build when the release lookup or the state write fails", async () => {
  for (const fail of [(method, path) => path.startsWith("/releases"), (method, path) => path === "/git/refs"]) {
    const world = fakeServices({ fail });
    await assert.rejects(world.run(), /500/);
    assert.equal(world.dispatches.length, 0);
  }
});

test("refreshes the state only on a status change or after 45 days", () => {
  const input = { version: "1.0.0", published: true, now };
  const state = (status, days) => ({ version: "1.0.0", status, updatedAt: daysAgo(days) });
  assert.equal(plan({ ...input, state: state("published", 44) }).state, null);
  assert.equal(plan({ ...input, state: state("published", 45) }).state.updatedAt, now.toISOString());
  assert.equal(plan({ ...input, state: state("attempted", 1) }).state.status, "published");
  assert.equal(plan({ ...input, published: false, state: state("attempted", 60) }).build, false);
});
