// Pure functions behind the worker: no fs, no host, so `orca plugin test` can check them directly.

export type ProjectRef = { id: string; name: string; hostId: string | null; path: string }
export type WorkspaceRef = {
  id: string
  projectId?: string | null
  path: string
  hostId: string | null
}
export type ProjectEntry = {
  projectId: string
  name: string
  workspaceId: string | null
  workspacePath: string | null
  unavailable: boolean
}

export const DEFAULT_LIMIT = 100
export const MAX_LIMIT = 500
export const MAX_FILES = 50_000

/** A project or workspace on this computer. Null is Orca's "no host recorded", as for a group folder. */
function isLocal(hostId: string | null | undefined): boolean {
  return hostId == null || hostId === 'local'
}

function samePath(left: string, right: string): boolean {
  return left.replace(/\/+$/, '') === right.replace(/\/+$/, '')
}

/**
 * One row per local project, in name order. The workspace is the one whose path is the project's
 * path, else the first local workspace recorded under that project. A project with neither is
 * marked unavailable so the panel can disable it.
 */
export function attachWorkspaces(
  projects: readonly ProjectRef[],
  workspaces: readonly WorkspaceRef[]
): ProjectEntry[] {
  const localWorkspaces = workspaces.filter((workspace) => isLocal(workspace.hostId))
  return projects
    .filter((project) => isLocal(project.hostId))
    .map((project) => {
      const workspace =
        localWorkspaces.find((candidate) => samePath(candidate.path, project.path)) ??
        localWorkspaces.find((candidate) => candidate.projectId === project.id)
      return {
        projectId: project.id,
        name: project.name,
        workspaceId: workspace?.id ?? null,
        workspacePath: workspace?.path ?? null,
        unavailable: workspace === undefined
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId))
}

/** `rg --files` output as relative paths, one per line. */
export function parseFileList(stdout: string): string[] {
  const files: string[] = []
  for (const raw of stdout.split('\n')) {
    let line = raw.trim()
    if (!line) continue
    if (line.startsWith('./')) line = line.slice(2)
    if (line) files.push(line)
  }
  return files
}

/**
 * Subsequence score, case-insensitive, or null when `query` is not a subsequence of `candidate`.
 * Segment starts and basename characters score extra, consecutive characters score extra, and a
 * long name loses a little.
 */
export function fuzzyScore(candidate: string, query: string): number | null {
  if (!query) return null
  const haystack = candidate.toLowerCase()
  const needle = query.toLowerCase()
  const basenameFrom = haystack.lastIndexOf('/')
  let score = 0
  let from = 0
  let previous = -1
  for (const character of needle) {
    const found = haystack.indexOf(character, from)
    if (found === -1) return null
    score += 1
    if (previous !== -1 && found === previous + 1) score += 6
    const before = found === 0 ? '/' : haystack[found - 1]
    if ('/-_.'.includes(before)) score += 8
    if (found > basenameFrom) score += 4
    score -= Math.min(found - (previous + 1), 10) * 0.5
    previous = found
    from = found + 1
  }
  return score - candidate.length * 0.02
}

export type RankedFile = { path: string; score: number }
export type Ranked = { matches: RankedFile[]; total: number; truncated: boolean }

export type ContentMatch = { path: string; line: number; text: string }
export type ContentMatches = { matches: ContentMatch[]; total: number; truncated: boolean }

export const MAX_LINE_CHARS = 300

/**
 * `rg --json` output as matches. Every event is one JSON object per line: `begin`, `match` and
 * `end` per file, then a `summary`. Only `match` rows carry a path, line number and line text.
 * A non-UTF-8 path or line has `bytes` instead of `text`; those are left out.
 */
export function parseContentMatches(stdout: string): ContentMatch[] {
  const matches: ContentMatch[] = []
  for (const raw of stdout.split('\n')) {
    if (!raw.trim()) continue
    let event: unknown
    try {
      event = JSON.parse(raw)
    } catch {
      continue
    }
    if (!event || typeof event !== 'object') continue
    const record = event as { type?: unknown; data?: unknown }
    if (record.type !== 'match' || !record.data || typeof record.data !== 'object') continue
    const data = record.data as {
      path?: { text?: unknown }
      lines?: { text?: unknown }
      line_number?: unknown
    }
    const file = data.path?.text
    const line = data.lines?.text
    const number = data.line_number
    if (typeof file !== 'string' || typeof line !== 'string') continue
    if (typeof number !== 'number' || !Number.isFinite(number)) continue
    matches.push({
      path: file.replace(/^\.\//, ''),
      line: number,
      text: displayLine(line)
    })
  }
  return matches
}

/** One matching line as the panel shows it: no line break, tabs as spaces, bounded length. */
function displayLine(text: string): string {
  const line = text.replace(/[\r\n]+$/, '').replace(/\t/g, '  ')
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line
}

/** Matches by path then line, so the same query and tree give the same order on every run. */
export function capContentMatches(
  matches: readonly ContentMatch[],
  limit = DEFAULT_LIMIT
): ContentMatches {
  const ordered = [...matches].sort(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line
  )
  const cap = Math.max(1, Math.min(Math.floor(limit) || DEFAULT_LIMIT, MAX_LIMIT))
  return {
    matches: ordered.slice(0, cap),
    total: ordered.length,
    truncated: ordered.length > cap
  }
}

export function rankFiles(files: readonly string[], query: string, limit = DEFAULT_LIMIT): Ranked {
  const needle = query.trim()
  if (!needle) return { matches: [], total: 0, truncated: false }
  const scored: RankedFile[] = []
  for (const file of files) {
    const score = fuzzyScore(file, needle)
    if (score !== null) scored.push({ path: file, score })
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.path.length - b.path.length ||
      a.path.localeCompare(b.path)
  )
  const cap = Math.max(1, Math.min(Math.floor(limit) || DEFAULT_LIMIT, MAX_LIMIT))
  return {
    matches: scored.slice(0, cap),
    total: scored.length,
    truncated: scored.length > cap
  }
}
