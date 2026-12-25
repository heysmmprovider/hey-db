# Development guide

[Back to the README](../README.md)

## Run locally

Install Node.js 22.12+ (or a supported newer release), a current stable Rust toolchain, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system. On macOS, install Xcode Command Line Tools.

```sh
npm ci
npm run desktop
```

`npm run dev` opens the frontend on `http://127.0.0.1:1420`. Browser mode is a demo preview; real database connections and credential storage require the desktop application.

## Build

```sh
# macOS .app and .dmg
APPLE_SIGNING_IDENTITY=- CI=true npm run tauri -- build --bundles app,dmg

# Windows installer, on Windows
npm run tauri -- build --bundles nsis

# Linux package, on Linux
npm run tauri -- build --bundles deb
```

Outputs are under `src-tauri/target/release/bundle/`. The included installer is for Apple Silicon on macOS 13 or later. Intel Macs require an x86_64 build or a universal build. Windows and Linux use the same codebase but have not yet received manual platform QA.

Local development builds do not require Apple signing credentials. Public macOS distribution should use a Developer ID certificate and notarization. Signing credentials belong in the release environment's secret store, never in source control.

## Signed and notarized Mac releases

Use the signed release command for public downloads. It submits the finished disk image to Apple's notary service. It does not publish to the website, App Store or GitHub.

1. Install a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) with its private key in the login Keychain. Check it with `security find-identity -v -p codesigning`. If multiple Developer ID Application identities are available, set `APPLE_SIGNING_IDENTITY` to the exact certificate name you want.
2. With Xcode installed, create the `hey-db-notarization` profile once using `xcrun notarytool store-credentials hey-db-notarization`. Follow the prompts for an App Store Connect key or Apple Account and app-specific password. Keep private keys outside the repository. Set `HEY_DB_NOTARY_PROFILE` if you already have a different [notarytool Keychain profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
3. Use the version to rebuild, or omit it to increment the patch number.

```sh
npm run release -- --notarize 0.1.8
```

Release builds remap the local home directory to `/builder` in Rust source paths. The Developer ID certificate still identifies the signer. The script checks the credentials before building, verifies the team on both signatures, and submits the signed DMG. It waits for Apple to accept it, staples and validates the ticket, checks Gatekeeper, then updates the local installer and checksum. Rejected submissions and failed verification leave the previous download in place.

## Release packaging

The ready-to-install preview lives in [`downloads/`](../downloads/README.md), alongside its SHA-256 checksum. The stable installer filename is `hey-db-macos-arm64.dmg`. Use that same file when publishing a download on [heymydb.com](https://heymydb.com).

For a local preview without the notarization checks, use an Apple Silicon Mac with native Node.js 22.12+, Rust installed through rustup, and Xcode Command Line Tools. The command below can replace the local download with an ad-hoc preview. Use the Build section above for an isolated development build.

```sh
npm run release -- 0.1.8
```

Use the version you want to release. `npm run release` without a version increments the patch number automatically; specifying the current version rebuilds it. Older versions and prerelease suffixes are rejected. Run `npm run release -- --help` for usage.

If the release stops at `npm ci` with an `EALLOWSCRIPTS` error, a user-level `allow-scripts` setting in `~/.npmrc` is being forwarded by `npm run` to the nested install, which newer npm versions reject for project installs. Start the script directly instead, which skips that forwarding:

```sh
node scripts/release.mjs --notarize 0.1.8
```

The script installs dependencies with `npm ci`, synchronizes the versions in npm, Tauri, Cargo, and both lockfiles, and runs the frontend, Rust, and temporary PostgreSQL tests plus formatting and Clippy checks. The UI reads its displayed version from `package.json`. It builds the Apple Silicon `.app` and `.dmg`, verifies the app version, architecture, signature, and disk image, then replaces these files:

- `downloads/hey-db-macos-arm64.dmg`
- `downloads/SHA256SUMS`

Build outputs are also available under `src-tauri/target/aarch64-apple-darwin/release/bundle/`. A failed build restores the previous version metadata and leaves the published download unchanged. Historical installers are preserved. If the process was forcibly killed, confirm it has stopped before removing `.local/release.lock` and retrying.

**The script does not stage, commit, tag, push, publish a GitHub release, or change the website.** Review and commit your source changes, version metadata, installer, and checksum together, then push to `main` yourself. The website's existing [download URL](https://github.com/heysmmprovider/hey-db/blob/main/downloads/hey-db-macos-arm64.dmg?raw=true) always targets that fixed path on `main`; pushing the replacement updates what it serves without changing the website. Merely building locally does not update the remote download.

To verify the prepared download yourself:

```sh
cd downloads
shasum -a 256 -c SHA256SUMS
```

For public releases, also verify the stapled ticket with `xcrun stapler validate downloads/hey-db-macos-arm64.dmg` from the repository root.

## Validate

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run test:database
```

The last command starts a temporary PostgreSQL server bound to localhost on a free port. It uses the `openssl` command to generate a temporary self-signed certificate for TLS tests. Its credentials are generated for that run, its data is synthetic, and its directory is removed afterward. It tests real updates, composite keys, exact large integers, NULL, SQL-looking values, stale-write conflicts, rollback, read-only results, cancellation, and result limits. It never connects to your own database. PostgreSQL test binaries are development dependencies and are not included in the desktop app.
