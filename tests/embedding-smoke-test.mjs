import assert from "node:assert/strict";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";

const root = process.env.TRANSFORMERS_ROOT;
if (!root) throw new Error("Set TRANSFORMERS_ROOT to the installed @huggingface/transformers package directory.");

const { env, pipeline } = createRequire(path.join(root, "package.json"))("@huggingface/transformers");
// OpenLore's own model, weights and cache, so this download is the one OpenLore reuses.
env.cacheDir = path.join(homedir(), ".openlore", "models");
env.allowLocalModels = false;

const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32" });
const [parse, settings, cake] = (await extractor(
  ["parse the config file", "read settings from disk", "bake a chocolate cake"],
  { pooling: "mean", normalize: true },
)).tolist();
await extractor.dispose();

const similarity = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
assert.equal(parse.length, 384);
assert.ok(Math.abs(similarity(parse, parse) - 1) < 1e-4, "vectors are normalized");
assert.ok(similarity(parse, settings) > similarity(parse, cake) + 0.2, "related texts are closer than unrelated ones");
console.log("Embedding smoke test passed: native load, model load, and vector similarity.");
