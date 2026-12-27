# LanceDB for macOS Intel

This repository provides prebuilt macOS Intel (`darwin-x64`) native binaries for the official `@lancedb/lancedb` Node.js package, along with the build and publication process for maintainers. If a GitHub Release exists for the LanceDB version your project uses, install that binary; compiling from source is only needed when preparing a new release.

**Binaries are built automatically by GitHub Actions.** A daily check looks for a new stable LanceDB version on npm. If there is one, GitHub builds it from the official source on a hosted macOS Intel runner, runs the official Node.js test suite, and publishes the Release only if the tests pass. A new version is therefore usually available within a day or so. Releases before 0.42.1 were built on a maintainer's Intel Mac.

## Install a published binary

Use a Release whose version exactly matches your project's `@lancedb/lancedb` npm dependency. The steps below download the binary and its metadata, check its checksum and GitHub attestation, then install it in a JavaScript project.

Requirements: macOS Intel, Node.js/npm, `curl`, `shasum`, and GitHub CLI (`gh`) for attestation verification.

```sh
VERSION=0.42.1
PROJECT_ROOT=/path/to/project
CACHE="$(mktemp -d)"
TAG="v$VERSION"
BASE="https://github.com/laurentftech/lancedb-intel/releases/download/$TAG"

for asset in lancedb.darwin-x64.node build-info.json SHA256SUMS; do
  curl -fL "$BASE/$asset" -o "$CACHE/$asset"
done
(cd "$CACHE" && shasum -a 256 -c SHA256SUMS)
gh attestation verify "$CACHE/lancedb.darwin-x64.node" --repo laurentftech/lancedb-intel

# Ensure the project has this exact SDK version; use the equivalent command
# for your package manager if the project does not use npm.
npm --prefix "$PROJECT_ROOT" install --save-exact "@lancedb/lancedb@$VERSION"
mkdir -p "$PROJECT_ROOT/node_modules/@lancedb/lancedb/dist"
cp "$CACHE/lancedb.darwin-x64.node" \
  "$PROJECT_ROOT/node_modules/@lancedb/lancedb/dist/lancedb.darwin-x64.node"
```

The official loader checks `dist/lancedb.darwin-x64.node` before loading a platform package. Run your application's LanceDB checks after installation. If the matching Release does not exist, the version may be too recent, its build may have failed, or it may predate the automatic builds. Ask a maintainer to publish that exact version; users do not need to compile it themselves.

The binary is installed inside `node_modules`, so reinstalling or updating `@lancedb/lancedb` removes it. Download and copy the matching Release again after such an update.

## Maintainers: build and publish a version

New stable versions are built and published automatically (see [Publish the Release](#publish-the-release)). Build a binary yourself only when a matching Release is missing or needs to be refreshed. The recipe was verified with LanceDB `0.40.0` on macOS `15.8`, Node `24.20.0` (`darwin-x64`), and Rust `1.98.1`. The first release build took **102 minutes** on this Intel Mac and produced a 192 MB `.node` module. Later builds with the same Cargo cache took under two seconds. `protoc` is required; Homebrew built it from source on this Intel host.

### Build requirements

- An Intel Mac running macOS, with Node.js and npm running as `darwin-x64`.
- Rust stable and Cargo.
- Xcode Command Line Tools.
- `protoc` (for example, `brew install protobuf`).
- Git and network access for the first source clone and Cargo crate downloads.

Check the runner's environment:

```sh
uname -m
node -p "process.platform + '-' + process.arch"
node --version
npm --version
rustc --version
cargo --version
protoc --version
xcode-select -p
```

### Compile and validate

Choose the exact npm version to publish. From this repository, the utility builds the official `lancedb/lancedb` tag `v<version>`, validates the Mach-O architecture and dynamic libraries, and smoke-tests that exact SDK in an isolated npm installation. This path does not require OpenLore:

```sh
VERSION=0.40.0
./lancedb-intel build --version "$VERSION"
```

The equivalent Cargo command, run from an official LanceDB source checkout at `v<version>`, is:

```sh
cargo build --locked --manifest-path nodejs/Cargo.toml \
  --target x86_64-apple-darwin --release -p lancedb-nodejs
```

Cargo writes `target/x86_64-apple-darwin/release/liblancedb_nodejs.dylib`. The Node loader expects the packaged name `lancedb.darwin-x64.node`. Confirm the architecture and dynamic dependencies with `file` and `otool -L`. The utility caches the module, build metadata, logs, and any Cargo lockfile patch under `~/.local/share/lancedb-intel/` (override with `LANCEDB_INTEL_HOME`). To use an existing official checkout, pass `--source /path/to/lancedb-checkout`.

For LanceDB `0.40.0`, the upstream tag has three workspace package versions in `Cargo.lock` that do not match the tag. The utility retries without `--locked` only when Cargo specifically reports that the lockfile needs updating, then verifies that only those three entries changed from `0.40.0-beta.12` to `0.40.0`.

### Publish the Release

The GitHub Actions workflow **Publish macOS Intel LanceDB build** builds and smoke-tests the requested version on a GitHub-hosted macOS Intel runner (`macos-15-intel`), then publishes the binary, build metadata, checksum, and build attestation in a GitHub Release. The release tag is `v<version>`. Pushes and tags do not trigger it.

A second workflow, **Check for a new LanceDB version**, runs daily. When the latest stable `@lancedb/lancedb` version on npm has no published binary here, it starts the publish workflow for it, once per version. A failed build is not retried automatically.

To build a version yourself, or to retry a failed one, use Actions → **Publish macOS Intel LanceDB build** → Run workflow and enter the exact LanceDB npm version.

The daily check stores the last version it handled in `state.json` on the `automation-state` branch; do not delete that branch. GitHub disables schedules in public repositories after 60 days without activity, so the check also refreshes this file every 45 days and re-enables itself on each run. GitHub does not document whether either counts as activity: if the schedule stops, re-enable the workflow from the Actions tab.

The publish workflow uses `contents: write`, `id-token: write`, and `attestations: write`. It does not need a self-hosted runner. It builds with thin LTO and 16 codegen units (`CARGO_PROFILE_RELEASE_LTO=thin`, `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16`), as upstream does for macOS arm64, because the default fat LTO exceeds the job time limit. It also strips local symbols (`CARGO_PROFILE_RELEASE_STRIP=symbols`), as upstream does for its published binaries. Local builds keep the upstream default unless you set these variables.

`onnxruntime-node` has no macOS Intel binary after 1.23.2. When the LanceDB lockfile selects a newer version, the workflow runs the Node.js test suite with 1.23.2 instead. This affects only the optional Transformers embedding function (`@lancedb/lancedb/embedding/transformers`): to use it on an Intel Mac, override `onnxruntime-node` to `1.23.2` in your project. The native LanceDB module does not depend on it.

## OpenLore integration example

The repository's `lancedb-intel` utility includes an adapter for npm-installed OpenLore. It discovers the selected installation's exact LanceDB version and installs a matching cached binary with backup and rollback support. The example below defaults to the global npm installation. If OpenLore is loaded from another package root (for example, a Pi extension installation), set `OPENLORE_ROOT` to that exact root first. A repair changes only that one installation. Other applications can install the published binary using the general steps above; their package lifecycle may need its own adapter.

To use a published Release with OpenLore, the commands below clone this utility into a temporary directory, download the release assets into its versioned cache, verify them, and run `repair`. They can be run from any directory:

```sh
set -e
UTILITY_DIR="$(mktemp -d)"
trap 'rm -rf "$UTILITY_DIR"' EXIT
git clone --depth 1 https://github.com/laurentftech/lancedb-intel.git "$UTILITY_DIR/lancedb-intel"

OPENLORE_ROOT="${OPENLORE_ROOT:-$(npm root -g)/openlore}"
LANCEDB_VERSION="$(node -e 'const p=require(process.argv[1]); process.stdout.write(p.optionalDependencies?.["@lancedb/lancedb"] ?? p.dependencies?.["@lancedb/lancedb"] ?? "")' "$OPENLORE_ROOT/package.json")"
CACHE="$HOME/.local/share/lancedb-intel/builds/$LANCEDB_VERSION"
TAG="v$LANCEDB_VERSION"
BASE="https://github.com/laurentftech/lancedb-intel/releases/download/$TAG"
mkdir -p "$CACHE"
for asset in lancedb.darwin-x64.node build-info.json SHA256SUMS; do
  curl -fL "$BASE/$asset" -o "$CACHE/$asset"
done
(cd "$CACHE" && shasum -a 256 -c SHA256SUMS)
gh attestation verify "$CACHE/lancedb.darwin-x64.node" --repo laurentftech/lancedb-intel
export OPENLORE_ROOT
"$UTILITY_DIR/lancedb-intel/lancedb-intel" repair
```

For Pi, inspect the `extensionPaths` in the Pi configuration and use the package root that Pi actually loads. For example, if it points to `~/.pi/agent/npm/node_modules/openlore`, set this before running the example above:

```sh
export OPENLORE_ROOT="$HOME/.pi/agent/npm/node_modules/openlore"
```

Use the path from your own Pi configuration if it differs. The example reads the LanceDB version from this selected package, so the download, cache lookup, repair, and smoke test all target the same OpenLore installation. If both the global CLI and Pi have separate OpenLore package roots, run the repair once for each root.

After a successful repair, stop the daemon that was already running so the next Pi tool call starts a process with the repaired native module:

```sh
PROJECT_ROOT=/path/to/your/project
node "$OPENLORE_ROOT/dist/cli/index.js" serve --stop --directory "$PROJECT_ROOT"
```

`repair` checks the cached version and metadata, installs the module, and runs a vector smoke test. If the matching Release is unavailable, it stops without changing the OpenLore installation. After an OpenLore update, run `./lancedb-intel repair` again. To undo the integration, run `./lancedb-intel restore`; it restores the previous binary if one existed, or removes the module managed by this utility.

### On-device embeddings

OpenLore can compute embeddings itself, without an embedding server (`openlore embed --local`). On an Intel Mac this fails with `Cannot find module '../bin/napi-v6/darwin/x64/onnxruntime_binding.node'`: `onnxruntime-node` has no macOS Intel binary after 1.23.2, and OpenLore installs a newer version. From a checkout of this repository, replace it in the OpenLore installation:

```sh
./lancedb-intel embeddings repair
```

The command finds the global OpenLore installation, or the one set in `OPENLORE_ROOT`. It downloads `onnxruntime-node` and `onnxruntime-common` 1.23.2 from npm, checks them against pinned hashes, swaps them in, and computes real embeddings as a test. If the test fails, the original package is put back. The first run also downloads the embedding model to `~/.openlore/models`, where OpenLore reuses it. If the installed version already has an Intel binary, nothing is replaced.

Then, in each project, switch to the on-device embedder and rebuild the index:

```sh
openlore embed --local
```

This setting takes priority over the `EMBED_BASE_URL` and `EMBED_MODEL` environment variables. To make it the default for every project that has no `embedding` block of its own, put it in `~/.openlore/config.json`, then rebuild each index with `openlore analyze --force`:

```json
{ "embedding": { "provider": "local", "model": "Xenova/all-MiniLM-L6-v2" } }
```

Run `embeddings repair` again after each OpenLore update, because npm reinstalls the newer version. `embeddings status` shows the current state, and `embeddings restore` puts the original package back. The OpenLore plugin for Claude Code uses its own runtime, which leaves out the embedding packages: it cannot use on-device embeddings, but the MCP server of the npm installation can.

## Scope and evidence

- The build supports macOS Intel only. It does not use Rosetta or cross compilation.
- Automated package discovery, install, repair, and rollback currently support OpenLore; the prebuilt binary itself can be installed in other projects that use the matching LanceDB SDK version.
- The first release build is resource intensive and can take a long time on older Intel Macs.

See [build feasibility](docs/feasibility.md) and [integration notes](docs/integration.md) for build results and adapter design.
