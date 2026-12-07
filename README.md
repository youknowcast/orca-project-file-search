# Project Files for Orca

Search any project's files from Orca's right sidebar, and open one without leaving the view you
are in. Built for working inside a bot chat: Orca's own Go to File (Mod+P) only
searches the active workspace, which in a bot chat is the bot's folder.

The plugin adds one components panel, **Project Files**. Pick a project, type part of a path, and
press Enter or click a match. The file opens in that project's workspace as a tab while the current
view stays put; the panel then shows "Opened README.md in my-project" and, only if the focused
workspace is somewhere else, a **Show workspace** button.

The panel asks the plugin's worker, which lists files with `rg --files` (honoring `.gitignore`),
caches the list per folder for about 30 seconds, and falls back to a plain walk when `rg` is not
available. The panel itself never touches the filesystem.

## Requirements

- Orca 1.4.291 or newer.
- ripgrep (`rg`) is recommended for fast, gitignore-aware listing.

## Install

From a checkout:

```
git clone git@github.com:youknowcast/orca-project-file-search.git
orca plugin dev load ./orca-project-file-search
```

The plugin runs a trusted worker (a Node process on this machine) and asks for approval. It
requests:

- `workspace:read` — list projects and workspaces, read the focused workspace
- `workspace:write` — open a file tab, and switch workspace only from the Show workspace button
- `storage:own` — remember the last project you picked

With a published repository, `orca plugin install youknowcast/orca-project-file-search` does the
same from a pinned commit.

## Limits

- A project needs a workspace on this computer. Remote (SSH, WSL, runtime) projects are listed as
  disabled, because the worker reads local folders only.
- An empty query searches nothing; there is no browse-all-files mode.
- The file list is capped at 50,000 entries and a search returns the first 100 matches.
- Hidden and git-ignored files are not found, because `rg --files` respects `.gitignore`.

## Development

No build step. `orca plugin test` runs the tests, `orca plugin check` validates and renders the
panel, and `orca plugin dev reload .` reloads a loaded development folder. `docs/verification.md`
records what was checked.
