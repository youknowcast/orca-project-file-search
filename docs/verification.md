# Project Files verification

Plugin key: `project-file-search`.
Built for Orca 1.4.291 (`engines.orca` `>=1.4.291`), template `worker-panel`.

## Load

```
orca plugin dev load .
```

It asks for approval because it runs a `trusted-worker` (a Node process on this machine) and these
capabilities:

- `workspace:read` reads projects, workspaces and the focused workspace (`project.list`,
  `workspace.list`, `workspace.readContext`)
- `workspace:write` calls `editor.open`, and calls `workspace.open` only for the Show workspace
  button
- `storage:own` remembers the last picked project and search mode (atoms `projectId` and
  `searchMode`)

## What it does

- One components panel, id `project-files`, title `Project Files`, icon `folder`, in the right sidebar.
- `Select` of local projects. The first usable project is chosen on load; the last choice persists in
  the plugin's storage. Projects with no local workspace show as disabled with "(no local workspace)".
- `Select` "Search in" with **File names** and **File contents**; the last choice persists too.
- `Input` with `type="search"`; `onChange` is debounced 120 ms, `onSubmit` (Enter) opens the
  highlighted match. The placeholder and label follow the mode.
- `Tree` results: arrow keys move the selection, Enter opens the highlighted row, and a click opens
  the row. In file mode the title is the basename and the description the parent directory; in
  content mode the title is the matching line and the description is `path:line`.
- Opening a file does not switch Orca's workspace. Afterwards the panel shows
  "Opened <path>[:line] in <project>" and, only when the focused workspace is not the file's project,
  a "Show workspace" button that switches on request.
- States: spinner while projects load or a search runs, danger callouts for project/search/open/show
  errors, empty states for "No local projects", "No matching files" and "No matching lines", and a
  count line ("N matches", "first 100", "file list capped").

## Worker handlers (`src/protocol.ts`, `src/worker.ts`)

- `projects.list` → `project.list` + `workspace.list`; local projects only (`hostId` `local` or null),
  sorted by name. Workspace = the local workspace whose path equals the project path, else the first
  local workspace with that `projectId`; otherwise `workspaceId: null` and `unavailable: true`.
  Returns `{ projectId, name, workspaceId, workspacePath, unavailable }` plus `truncated`.
- `files.search { workspacePath, query, limit? }` → `rg --files` in that folder (respects
  `.gitignore`, skips hidden files), 30 s cache per path, 50k entry cap, 16 MiB stdout cap, 15 s rg
  timeout; falls back to a Node `fs` walk that skips `.git` and `node_modules`. Fuzzy subsequence
  match, case-insensitive, rewarding path-segment starts and basename characters. Returns the top 100
  by default (max 500) as `{ path, score }` with `total`, `truncated` (results cut) and `listCapped`.
  Empty or whitespace query returns no matches without touching the filesystem.
- `contents.search { workspacePath, query, limit? }` → `rg --json` in that folder with
  `--fixed-strings --smart-case`, `--max-filesize 2M`, and
  `--glob '!node_modules' --glob '!.git'`. `rg` itself skips hidden and git-ignored files and binary
  files. The worker parses each `match` event into `{ path, line, text }`, trims tabs and line
  breaks, cuts a displayed line at 300 characters, sorts by path then line, and returns the top 100
  by default (max 500) with `total` and `truncated`. An empty query returns no matches. A missing
  `rg`, a timeout (15 s) or more than 16 MiB of output reaches the panel as `unavailable`, `timeout`
  or `too_large`.
- `file.open { workspaceId, path }` → resolves `path` against the workspace, refuses anything that
  leaves it, then calls **only** `editor.open` with the workspace-relative path. It then reads
  `workspace.readContext` and returns `{ opened: true, workspaceId, focusedWorkspaceId }`, so the
  panel knows whether focus moved. `workspace.open` is never called here.
- `workspace.show { workspaceId }` → `workspace.open`, for the panel's Show workspace button.
- `workspace.focused` → `workspace.readContext` as `{ workspaceId }`; used by the live check and
  available to the panel for any future focus read.

## Verification

`orca plugin test .` → 29/29, exit 0 (`src/core.test.ts`, `src/worker.test.ts`,
`src/panel.test.tsx`). The worker test covers content search against a real temporary folder: a
git-ignored directory, `node_modules`, a binary file and a file over 2 MiB are left out, while
case-insensitive matches are found in path/line order.

`orca plugin check . --json` → ok true, valid true, 3 scenarios with 0 issues and 0 warnings.

`npx -y -p typescript@5 tsc -p .` (TypeScript 5.9.3) → exit 0.

Live dev plugin check on a local project: `contents.search` with query `rg --files` returned 11
matches with path, line and text; with `limit: 5` it returned 5 matches and `truncated: true`.
`file.open { workspaceId, path: "README.md" }` returned `{ opened: true }` with the focused
workspace unchanged, and `workspace.open` was not called during that request. So `editor.open` alone
opens the file without switching workspace.

## Limitations

- Remote projects (SSH, runtime, and WSL paths on a Windows host) are listed but disabled: the worker
  only reads folders on this machine.
- Empty query searches nothing; there is no "browse all files" mode.
- File-name results are the top 100 of up to 50,000 listed files; hidden and git-ignored files are
  invisible through `rg` (the fs fallback lists them, which only matters when rg cannot run).
- File-content search needs `rg` on the machine; there is no Node fallback. It is literal, not
  regex, and skips files over 2 MiB and binary files.
- Orca's `editor.open` has no line parameter, so a content result opens the file at the top rather
  than scrolling to the matching line.
- The file tab opens in the current workspace's editor area; the panel does not claim the tab is
  visible until the owner looks, and "Show workspace" is the only way it moves focus.
