// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { ContentMatches, ProjectEntry, Ranked } from './core'

export type { ContentMatch, ContentMatches, ProjectEntry, Ranked, RankedFile } from './core'

export type ProjectsAnswer = { projects: ProjectEntry[]; truncated: boolean }
export type SearchAnswer = Ranked & { listCapped: boolean }
export type ContentAnswer = ContentMatches
/** `focusedWorkspaceId` is read after `editor.open`, so the panel knows whether focus moved. */
export type OpenAnswer = {
  opened: true
  workspaceId: string
  focusedWorkspaceId: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** Local projects, each with the local workspace that opens its files. */
    'projects.list': { output: ProjectsAnswer }
    /** Fuzzy file search under a workspace path, best match first. */
    'files.search': {
      input: { workspacePath: string; query: string; limit?: number }
      output: SearchAnswer
    }
    /** Literal line search over a workspace path, by path then line. */
    'contents.search': {
      input: { workspacePath: string; query: string; limit?: number }
      output: ContentAnswer
    }
    /** Opens `path` (relative to the workspace) in an editor tab without switching workspace. */
    'file.open': {
      input: { workspaceId: string; path: string }
      output: OpenAnswer
    }
    /** Switches Orca to the workspace, for the panel's "Show workspace" button. */
    'workspace.show': { input: { workspaceId: string }; output: { opened: true } }
    /** The workspace Orca has focused now; the live check reads it around `file.open`. */
    'workspace.focused': { output: { workspaceId: string | null } }
  }
}
