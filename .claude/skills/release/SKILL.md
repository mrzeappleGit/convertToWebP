---
name: release
description: Use when the owner asks to release, ship or publish a new CipherLoom version.
argument-hint: "[version]"
disable-model-invocation: true
---

# Release CipherLoom

Merging the release pull request publishes the version to every user. Prepare everything, then stop at the pull request.

**"Release X", green checks and a deadline are not a yes to merge.** The yes comes after the owner has seen the finished pull request. Commits added after it need a new yes.

If the owner is in a hurry, say early that publishing alone takes about 15 minutes after the merge.

## Prepare

1. **See what is new.** `git fetch --tags`, `git log --oneline v<last>..origin/master`, `gh pr list`. If nothing has merged since the last release, say so and stop. No version given: a new tool or feature is a minor version, fixes only are a patch.
2. **Branch** `release/<version>` from `origin/master`. If the checkout has uncommitted work, leave it alone and use a separate worktree. That needs `npm ci`, a copy of the main checkout's `resources/ffmpeg.exe`, and its `env.ps1` for the Rust tests.
3. **Bump all five version files:**
   - `npm version <version> --no-git-tag-version` (`package.json`, `package-lock.json`)
   - `version` in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`
   - `cargo update --workspace --offline --manifest-path src-tauri/Cargo.toml` (`Cargo.lock`)
4. **Write the text** for people who use the app, not developers:
   - `docs/releases/v<version>.md`, in the shape of the previous one
   - the first section of `src/workspace/WhatsNew.tsx`, and any older "New in" label it makes stale
   - anything in `README.md` that the release makes untrue
5. **Run every check** in `CLAUDE.md`, Rust tests included, even when no Rust changed. Open What's new in the real app and read it at the new version.
6. **Open the pull request.** Commit as `Release CipherLoom <version> with <headline>`. Start the description with "**Merging this publishes <version>.**", then what changed, what was tested and what to check after the release. Wait for its checks.

## Stop

Report the pull request link, its latest commit (`gh pr view <number> --json headRefOid`), the check results, the What's new text and anything not tested. Ask: "Merge this and publish <version> to everyone?" Then end the turn.

## After the yes

7. `gh pr merge <number> --merge --match-head-commit <the full commit you reported>`. If GitHub refuses because the commit changed, stop and ask for a new yes. Then `gh run watch <run-id> --exit-status` on the `master` run. CI creates the tag and the release. If the run fails, report it. A fix is a new pull request and needs its own yes.
8. `gh release view v<version> --json isDraft,assets` must show a published release with these 9 files, and `gh release list` must mark it Latest, because the updater reads that:
   - `CipherLoom.exe`, `CipherLoom-macos-arm64.app.tar.gz`, `CipherLoom-linux-x64.AppImage`, and a `.sig` for each
   - `CipherLoom-windows.zip`, `CipherLoom-macos.zip`, `CipherLoom-linux.zip`
9. Update a copy of the previous version from inside the app. Run it from a temporary folder, with the test-copy settings folders from `CLAUDE.md`. For any platform you can't try, say "not verified" and what to look for.

If the release is bad, offer `gh release edit v<previous> --latest`, which stops the app offering it. People who already updated need a fixed release.
