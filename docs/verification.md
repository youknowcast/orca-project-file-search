# Project Files — Orca plugin prototype

Path: `~/Documents/workspace/orca-project-file-search`
Plugin key: `local.project-file-search`
Built for Orca 1.4.291 (`engines.orca` `>=1.4.291`), template `worker-panel`.

## Load

```
orca plugin dev load ~/Documents/workspace/orca-project-file-search
```

It asks for approval because it runs a `trusted-worker` (a Node process on this machine) and these
capabilities:

- `workspace:read` — read projects, workspaces and the focused workspace (`project.list`,
  `workspace.list`, `workspace.readContext`)
- `workspace:write` — `editor.open`, and `workspace.open` only for the Show workspace button
- `storage:own` — remember the last picked project (atom key `projectId`)

## What it does

- One components panel, id `project-files`, title `Project Files`, icon `folder`, in the right sidebar.
- `Select` of local projects. The first usable project is chosen on load; the last choice persists in
  the plugin's storage. Projects with no local workspace show as disabled with "(no local workspace)".
- `Input` with `type="search"`; `onChange` is debounced 120 ms, `onSubmit` (Enter) opens the first match.
- `List`/`ListItem` results: title is the basename, description the parent directory, icon `file`.
  Pressing one opens it.
- Opening a file does not switch Orca's workspace. Afterwards the panel shows
  "Opened <path> in <project>" and, only when the focused workspace is not the file's project, a
  "Show workspace" button that switches on request.
- States: spinner while projects load or a search runs, danger callouts for project/search/open/show
  errors, empty states for "No local projects" and "No matching files", and a count line
  ("N matches", "first 100", "file list capped").

## Worker handlers (`src/protocol.ts`, `src/worker.ts`)

- `projects.list` → `project.list` + `workspace.list`; local projects only (`hostId` `local` or null),
  sorted by name. Workspace = the local workspace whose path equals the project path, else the first
  local workspace with that `projectId`; otherwise `workspaceId: null` and `unavailable: true`.
  Returns `{ projectId, name, workspaceId, workspacePath, unavailable }` plus `truncated`.
- `files.search { workspacePath, query, limit? }` → `rg --files` in that folder (respects .gitignore,
  skips hidden files), 30 s cache per path, 50k entry cap, 16 MiB stdout cap, 15 s rg timeout; falls
  back to a Node `fs` walk that skips `.git` and `node_modules`. Fuzzy subsequence match,
  case-insensitive, rewarding path-segment starts and basename characters. Returns the top 100 by
  default (max 500) as `{ path, score }` with `total`, `truncated` (results cut) and `listCapped`.
  Empty or whitespace query returns no matches without touching the filesystem.
- `file.open { workspaceId, path }` → resolves `path` against the workspace, refuses anything that
  leaves it, then calls **only** `editor.open` with the workspace-relative path. It then reads
  `workspace.readContext` and returns `{ opened: true, workspaceId, focusedWorkspaceId }`, so the
  panel knows whether focus moved. `workspace.open` is never called here.
- `workspace.show { workspaceId }` → `workspace.open`, for the panel's Show workspace button.
- `workspace.focused` → `workspace.readContext` as `{ workspaceId }`; used by the live check and
  available to the panel for any future focus read.

## Verification

`orca plugin test .` → 22/22, exit 0 (`src/core.test.ts`, `src/worker.test.ts`, `src/panel.test.tsx`).
`orca plugin check . --json` → ok true, valid true, 3 scenarios with 0 issues and 0 warnings.
`npx -y -p typescript@5 tsc -p .` (TypeScript 5.9.3) → exit 0.

Live dev plugin (`orca plugin dev reload …` → `already-approved`, status running), target
`identity:wt2:local:f265a975-2909-46e5-8c76-5af0d24f4119` (my-project):

- `workspace.focused` before → `folder:13a5e472-3dcb-43b0-be3e-999754da61e5`
- `file.open { workspaceId: <my-project>, path: "README.md" }` →
  `{ opened: true, workspaceId: "identity:wt2:local:f265a975-2909-46e5-8c76-5af0d24f4119",
  focusedWorkspaceId: "folder:13a5e472-3dcb-43b0-be3e-999754da61e5" }`
- `workspace.focused` after → `folder:13a5e472-3dcb-43b0-be3e-999754da61e5`

So `editor.open` alone opens the file without switching workspace, and `workspace.open` was not
called during that test.

## Limitations

- Remote projects (SSH, runtime, and WSL paths on a Windows host) are listed but disabled: the worker
  only reads folders on this machine.
- Empty query searches nothing; there is no "browse all files" mode.
- Results are the top 100 of up to 50,000 listed files; hidden and git-ignored files are invisible
  through `rg` (the fs fallback lists them, which only matters when rg cannot run).
- The file tab opens in the current workspace's editor area; the panel does not claim the tab is
  visible until the owner looks, and "Show workspace" is the only way it moves focus.
