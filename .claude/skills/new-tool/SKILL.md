---
name: new-tool
description: Use when adding a tool to CipherLoom, or when catalog, preset or tool-count tests fail after one was added.
---

# Add a CipherLoom tool

Every tool needs its own files plus an entry in each shared file below. Copy the closest existing tool as it is now. `git show --stat ac35335` lists what adding Zip Editor touched, but later commits fixed its code.

**Its own files:** `src/components/<Tool>.tsx`, `src/__tests__/<Tool>.test.tsx`, and `src-tauri/src/<module>.rs` with its tests if it needs the backend.

| Shared file | Change |
|---|---|
| `src/workspace/catalog.ts` | `ToolId`, and a `tools` entry with purpose, keywords, accepted extensions and `load` |
| `src/automation/options.ts` | Saved options, or `{}` for none |
| `src/workspace/Dashboard.tsx` | An icon path drawn in code. Without one, the tool shows its category's icon |
| `src-tauri/src/lib.rs` | `mod` line, and each command in `generate_handler!` |
| `src/__tests__/catalog.test.ts` | Tool list, a search phrase, the blank-search order, and extension routing. If the extension already sits in a shared row, move it to its own |
| `src/__tests__/Presets.test.tsx` | Example options, or `null` |
| `src/__tests__/Workspace.test.tsx` | Tool count |
| `src/__tests__/personalization.test.tsx` | "new tools" count |
| `README.md` | Tool count in the intro, and a section under Tools |

Sometimes also:

- New layout: `src/styles/tools.css`.
- A new crate or package: its manifest and lockfile, its licence text in `src/assets/`, and that text's import and `LICENSES` entry in `src/App.tsx`.

Leave the version and `WhatsNew.tsx` for the release.

**Done when** the checks in `CLAUDE.md` pass, and in the real app the tool has opened a real file and saved its result with the original still intact.
