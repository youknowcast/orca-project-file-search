# Project Files for Orca

Search any project's files from Orca's right sidebar, by file name or by text inside the files, and
open one without leaving the view you are in. Built for working inside a bot chat. Orca's own Go to
File (Mod+P) only searches the active workspace, which in a bot chat is the bot's folder.

The plugin adds one components panel, **Project Files**. Pick a project, choose **File names** or
**File contents**, type a query, and press Enter or pick a row. Results are a tree you can drive
with the keyboard. The arrow keys move, and Enter opens the highlighted row. The file opens in that
project's workspace as a tab while the current view stays put; the panel then shows "Opened
README.md in my-project" and, only if the focused workspace is somewhere else, a **Show workspace**
button. A content result also shows the path, line number and matching line.

The panel asks the plugin's worker, which lists files with `rg --files` (honoring `.gitignore`) and
searches file contents with `rg --json` as literal lines. It caches the file list per folder for
about 30 seconds and falls back to a plain walk for listing when `rg` is not available. The panel
itself never touches the filesystem.

## Requirements

- Orca 1.4.291 or newer.
- ripgrep (`rg`): required for file-content search, and recommended for fast, gitignore-aware
  file-name listing.

## Install

From a checkout:

```
git clone git@github.com:youknowcast/orca-project-file-search.git
orca plugin dev load ./orca-project-file-search
```

The plugin runs a trusted worker (a Node process on this machine) and asks for approval. It
requests:

- `workspace:read` reads projects and workspaces and the focused workspace
- `workspace:write` opens a file tab, and switches workspace only from the Show workspace button
- `storage:own` remembers the last project and search mode you picked

With a published repository, `orca plugin install youknowcast/orca-project-file-search` does the
same from a pinned commit.

## Limits

- A project needs a workspace on this computer. Remote (SSH, WSL, runtime) projects are listed as
  disabled, because the worker reads local folders only.
- An empty query searches nothing; there is no browse-all-files mode.
- The file list is capped at 50,000 entries and a search returns the first 100 matches.
- File-content search is literal (no regex) and smart-case: an all-lowercase query matches either
  case. It skips binary files, files over 2 MiB, `node_modules`, hidden files and git-ignored files,
  and shows the first 100. A line longer than 300 characters is cut for display.
- Orca's `editor.open` takes only a path, so opening a content result does not scroll the editor to
  the matching line. The panel still shows the path and line for the match.

## Development

No build step. `orca plugin test` runs the tests, `orca plugin check` validates and renders the
panel, and `orca plugin dev reload .` reloads a loaded development folder. `docs/verification.md`
records what was checked.
