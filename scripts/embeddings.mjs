// Makes OpenLore's on-device embedder (Transformers.js + onnxruntime-node) load on
// Intel Macs. onnxruntime-node ships no darwin/x64 binary after 1.23.2, so the copy
// npm installed is replaced by 1.23.2, with rollback if the embedder does not work.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ORT_VERSION = "1.23.2";
const PACKAGES = {
  "onnxruntime-node": "sha512-OBTsG0W8ddBVOeVVVychpVBS87A9YV5sa2hJ6lc025T97Le+J4v++PwSC4XFs1C62SWyNdof0Mh4KvnZgtt4aw==",
  "onnxruntime-common": "sha512-5LFsC9Dukzp2WV6kNHYLNzp8sT6V02IubLCbzw2Xd6X5GOlr65gAX6xiJwyi2URJol/s71gaQLC5F2C25AAR2w==",
};
const MARKER = ".lancedb-intel.json";
const smokeTest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "embedding-smoke-test.mjs");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Finds a package directory the way Node does, without needing it to load. */
function packageDir(name, fromDir) {
  const lookup = createRequire(path.join(fromDir, "package.json")).resolve.paths(name) ?? [];
  return lookup.map((dir) => path.join(dir, name)).find((dir) => existsSync(path.join(dir, "package.json")));
}

export function hasIntelBinary(ortRoot) {
  const bin = path.join(ortRoot, "bin");
  return existsSync(bin) && readdirSync(bin)
    .some((api) => existsSync(path.join(bin, api, "darwin", "x64", "onnxruntime_binding.node")));
}

export function inspectEmbeddings(openLoreRoot) {
  const transformersRoot = packageDir("@huggingface/transformers", openLoreRoot);
  if (!transformersRoot) {
    throw new Error("This OpenLore installation does not include @huggingface/transformers; its on-device embedder is unavailable.");
  }
  const ortRoot = packageDir("onnxruntime-node", transformersRoot);
  if (!ortRoot) throw new Error("onnxruntime-node is not installed; reinstall OpenLore first.");
  const markerPath = path.join(ortRoot, MARKER);
  return {
    transformersRoot,
    ortRoot,
    // Beside the package, so both swaps are atomic renames and an npm update discards it.
    backupRoot: path.join(path.dirname(ortRoot), ".onnxruntime-node.lancedb-intel-backup"),
    version: readJson(path.join(ortRoot, "package.json")).version,
    marker: existsSync(markerPath) ? readJson(markerPath) : null,
    intelBinary: hasIntelBinary(ortRoot),
  };
}

export function verifyIntegrity(content, expected) {
  const actual = `sha512-${createHash("sha512").update(content).digest("base64")}`;
  if (actual !== expected) throw new Error(`Integrity check failed: expected ${expected}, got ${actual}`);
}

/** Returns a verified tarball, downloading it into the cache if needed. */
async function fetchPackage(name, cacheRoot) {
  const file = path.join(cacheRoot, "onnxruntime", `${name}-${ORT_VERSION}.tgz`);
  if (existsSync(file)) {
    try {
      verifyIntegrity(await readFile(file), PACKAGES[name]);
      return file;
    } catch {
      // A damaged cache entry is downloaded again below.
    }
  }
  const url = `https://registry.npmjs.org/${name}/-/${name}-${ORT_VERSION}.tgz`;
  console.log(`Downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  const content = Buffer.from(await response.arrayBuffer());
  verifyIntegrity(content, PACKAGES[name]);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, file);
  return file;
}

function test(transformersRoot) {
  const result = spawnSync(process.execPath, [smokeTest], {
    env: { ...process.env, TRANSFORMERS_ROOT: transformersRoot },
    stdio: "inherit",
  });
  if (result.status !== 0) throw new Error("Embedding smoke test failed.");
}

async function restore(state) {
  if (!state.marker) throw new Error("onnxruntime-node is not managed by lancedb-intel; nothing will be changed.");
  if (!existsSync(state.backupRoot)) throw new Error("The original onnxruntime-node backup is missing; reinstall OpenLore to restore it.");
  const discarded = `${state.backupRoot}.discarded`;
  await rm(discarded, { recursive: true, force: true });
  await rename(state.ortRoot, discarded);
  try {
    await rename(state.backupRoot, state.ortRoot);
  } catch (error) {
    await rename(discarded, state.ortRoot);
    throw error;
  }
  await rm(discarded, { recursive: true, force: true });
  console.log(`Restored onnxruntime-node ${state.marker.replacedVersion}.`);
}

async function repair(openLoreRoot, state, cacheRoot) {
  if (state.intelBinary) {
    console.log(`onnxruntime-node ${state.version} already has a macOS Intel binary; nothing to replace.`);
    return test(state.transformersRoot);
  }
  const node = await fetchPackage("onnxruntime-node", cacheRoot);
  const common = await fetchPackage("onnxruntime-common", cacheRoot);
  const staged = await mkdtemp(path.join(path.dirname(state.ortRoot), ".onnxruntime-node.lancedb-intel-"));
  try {
    const extract = (archive, destination) =>
      execFileSync("tar", ["-xzf", archive, "-C", destination, "--strip-components=1"]);
    extract(node, staged);
    // The JavaScript and native halves must match, so 1.23.2 brings its own common package.
    const commonDir = path.join(staged, "node_modules", "onnxruntime-common");
    await mkdir(commonDir, { recursive: true });
    extract(common, commonDir);
    if (!hasIntelBinary(staged)) throw new Error(`onnxruntime-node ${ORT_VERSION} has no macOS Intel binary.`);
    await writeFile(path.join(staged, MARKER), `${JSON.stringify({
      version: ORT_VERSION,
      replacedVersion: state.version,
      installedAt: new Date().toISOString(),
    }, null, 2)}\n`);

    // The package in place is unmanaged here, so a leftover backup is stale.
    await rm(state.backupRoot, { recursive: true, force: true });
    await rename(state.ortRoot, state.backupRoot);
    try {
      await rename(staged, state.ortRoot);
    } catch (error) {
      await rename(state.backupRoot, state.ortRoot);
      throw error;
    }
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  console.log(`Replaced onnxruntime-node ${state.version} with ${ORT_VERSION} in ${state.ortRoot}.`);
  try {
    test(state.transformersRoot);
  } catch (error) {
    await restore(inspectEmbeddings(openLoreRoot));
    throw new Error(`${error.message} The replacement was rolled back.`);
  }
}

export async function runEmbeddings(action, { openLoreRoot, cacheRoot }) {
  if (!["status", "repair", "test", "restore"].includes(action)) {
    throw new Error("Usage: lancedb-intel embeddings <status|repair|test|restore>");
  }
  const state = inspectEmbeddings(openLoreRoot);
  if (action === "status") {
    console.log(`OpenLore: ${openLoreRoot}`);
    console.log(`onnxruntime-node: ${state.version}${state.marker ? ` (replaces ${state.marker.replacedVersion})` : ""}`);
    console.log(`macOS Intel binary: ${state.intelBinary ? "present" : "missing; run lancedb-intel embeddings repair"}`);
    return;
  }
  if (action === "restore") return restore(state);
  if (process.platform !== "darwin" || process.arch !== "x64") {
    throw new Error(`This command targets macOS Intel only; current runtime is ${process.platform}-${process.arch}.`);
  }
  if (action === "test") return test(state.transformersRoot);
  return repair(openLoreRoot, state, cacheRoot);
}
