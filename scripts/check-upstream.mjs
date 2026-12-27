// Daily check run by .github/workflows/check-upstream.yml: start one Intel build
// when a stable LanceDB version has no published binary in this repository.
import { pathToFileURL } from "node:url";

const packageUrl = "https://registry.npmjs.org/@lancedb/lancedb/latest";
const binaryName = "lancedb.darwin-x64.node";
const stateBranch = "automation-state";
const statePath = "state.json";
const keepaliveDays = 45;

// Returns the state to save, or null to leave the branch untouched.
export function plan({ version, published, state, now }) {
  const attempted = state?.version === version;
  const build = !published && !attempted;
  const status = published ? "published" : "attempted";
  const age = state ? (now - new Date(state.updatedAt)) / 86_400_000 : Infinity;
  if (attempted && state.status === status && age < keepaliveDays) return { build, state: null };
  return { build, state: { version, status, updatedAt: now.toISOString() } };
}

export async function checkUpstream({ repository, token, ref, fetch = globalThis.fetch, now = new Date(), log = console.log }) {
  const github = async (method, path, body, allowed = []) => {
    const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
      body: body && JSON.stringify(body),
    });
    if (allowed.includes(response.status)) return null;
    if (!response.ok) throw new Error(`GitHub ${method} ${path} failed: ${response.status} ${await response.text()}`);
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  };

  // Resets the 60-day timer that disables schedules in inactive repositories.
  // GitHub does not document this effect; the state commits are the other half.
  await github("PUT", "/actions/workflows/check-upstream.yml/enable");

  const npm = await fetch(packageUrl);
  if (!npm.ok) throw new Error(`npm registry failed: ${npm.status}`);
  const { version } = await npm.json();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a stable version: ${version}`);

  const release = await github("GET", `/releases/tags/v${version}`, undefined, [404]);
  const published = Boolean(release?.assets.some((asset) => asset.name === binaryName));

  const file = await github("GET", `/contents/${statePath}?ref=${stateBranch}`, undefined, [404]);
  const state = file && JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));

  const next = plan({ version, published, state, now });
  // Save before dispatching, so a failure can never start a build every day.
  if (next.state) {
    const content = `${JSON.stringify(next.state, null, 2)}\n`;
    const message = `chore: LanceDB ${version} ${next.state.status}`;
    if (file) {
      await github("PUT", `/contents/${statePath}`, {
        branch: stateBranch, message, sha: file.sha, content: Buffer.from(content).toString("base64"),
      });
    } else {
      // First run: create the branch with its own history, holding only the state.
      const tree = await github("POST", "/git/trees", { tree: [{ path: statePath, mode: "100644", type: "blob", content }] });
      const commit = await github("POST", "/git/commits", { message, tree: tree.sha, parents: [] });
      await github("POST", "/git/refs", { ref: `refs/heads/${stateBranch}`, sha: commit.sha });
    }
  }
  if (next.build) {
    await github("POST", "/actions/workflows/publish-intel.yml/dispatches", { ref, inputs: { lancedb_version: version } });
    log(`::notice::Started the Intel build of LanceDB ${version}`);
  } else if (published) {
    log(`LanceDB ${version} is already published.`);
  } else {
    log(`::warning::LanceDB ${version} was already attempted but is not published. Check its build, then run it manually.`);
  }
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, BUILD_REF: ref } = process.env;
  if (!repository || !token || !ref) throw new Error("GITHUB_REPOSITORY, GITHUB_TOKEN and BUILD_REF are required");
  await checkUpstream({ repository, token, ref });
}
