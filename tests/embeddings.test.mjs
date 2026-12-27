import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { hasIntelBinary, inspectEmbeddings, runEmbeddings, verifyIntegrity } from "../scripts/embeddings.mjs";

function writePackage(dir, name, version) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version }));
}

function fixture(t, { transformers = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "lancedb-intel-embeddings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writePackage(root, "openlore", "1.0.0");
  const modules = path.join(root, "node_modules");
  if (transformers) writePackage(path.join(modules, "@huggingface", "transformers"), "@huggingface/transformers", "4.0.0");
  const ortRoot = path.join(modules, "onnxruntime-node");
  writePackage(ortRoot, "onnxruntime-node", "1.30.0");
  return { root, ortRoot };
}

test("detects whether onnxruntime-node has an Intel binary", (t) => {
  const { root, ortRoot } = fixture(t);
  assert.equal(inspectEmbeddings(root).intelBinary, false);
  const bin = path.join(ortRoot, "bin", "napi-v6", "darwin", "x64");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "onnxruntime_binding.node"), "");
  assert.equal(hasIntelBinary(ortRoot), true);
});

test("reports an OpenLore installation without the optional embedder", (t) => {
  const { root } = fixture(t, { transformers: false });
  assert.throws(() => inspectEmbeddings(root), /does not include @huggingface\/transformers/);
});

test("rejects a package that does not match its pinned integrity", () => {
  assert.throws(() => verifyIntegrity(Buffer.from("changed"), "sha512-expected"), /Integrity check failed/);
});

test("restore puts the original package back and refuses unmanaged ones", async (t) => {
  const { root, ortRoot } = fixture(t);
  await assert.rejects(runEmbeddings("restore", { openLoreRoot: root }), /not managed by lancedb-intel/);

  const { backupRoot } = inspectEmbeddings(root);
  writePackage(backupRoot, "onnxruntime-node", "1.30.0");
  writePackage(ortRoot, "onnxruntime-node", "1.23.2");
  writeFileSync(path.join(ortRoot, ".lancedb-intel.json"), JSON.stringify({ replacedVersion: "1.30.0" }));
  await runEmbeddings("restore", { openLoreRoot: root });

  assert.equal(JSON.parse(readFileSync(path.join(ortRoot, "package.json"), "utf8")).version, "1.30.0");
  assert.equal(existsSync(backupRoot), false);
});
