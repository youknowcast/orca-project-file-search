// The plugin's own worker. Orca starts it on the panel's first plugin.request and transpiles this
// file when it loads: no build step. It is the only part that touches the filesystem.
import { execFile } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  DEFAULT_LIMIT,
  MAX_FILES,
  attachWorkspaces,
  capContentMatches,
  parseContentMatches,
  parseFileList,
  rankFiles
} from './core'

const CACHE_MS = 30_000
const MAX_BYTES = 16 * 1024 * 1024
const RG_TIMEOUT_MS = 15_000
const CONTENT_MAX_FILE_BYTES = '2M'

type FileList = { files: string[]; capped: boolean }
const cache = new Map<string, FileList & { at: number }>()

/** An error the panel receives with a host error code, as `panels.handle` documents. */
function failed(code: string, message: string): Error {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

/**
 * `rg --files` respects .gitignore, skips hidden files and is what ripgrep 16 gives us. Exit code 1
 * with no output means nothing matched; any other failure sends the caller to the fs walk.
 */
function rgFiles(root: string): Promise<FileList> {
  return new Promise((resolve, reject) => {
    execFile(
      'rg',
      ['--files', '--color=never'],
      { cwd: root, encoding: 'utf8', maxBuffer: MAX_BYTES, timeout: RG_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          if ((error as { code?: string | number }).code === 1 && !stdout) {
            resolve({ files: [], capped: false })
            return
          }
          reject(error)
          return
        }
        const files = parseFileList(stdout)
        resolve({ files: files.slice(0, MAX_FILES), capped: files.length > MAX_FILES })
      }
    )
  })
}

/** The fallback when rg cannot run: a plain walk that skips .git and node_modules. */
async function walkFiles(root: string): Promise<FileList> {
  const files: string[] = []
  const pending = ['']
  while (pending.length > 0 && files.length < MAX_FILES) {
    const relative = pending.pop() ?? ''
    const entries = await readdir(relative ? path.join(root, relative) : root, {
      withFileTypes: true
    })
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const child = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) pending.push(child)
      else if (entry.isFile()) files.push(child)
    }
  }
  return { files, capped: files.length >= MAX_FILES && pending.length > 0 }
}

async function readFileList(root: string): Promise<FileList> {
  const now = Date.now()
  const cached = cache.get(root)
  if (cached && now - cached.at < CACHE_MS) {
    return { files: cached.files, capped: cached.capped }
  }
  const fresh = await rgFiles(root).catch(() => walkFiles(root))
  cache.set(root, { ...fresh, at: now })
  return fresh
}

/**
 * `rg --json` over a project folder. Fixed strings keep regex characters literal, `--smart-case`
 * matches like a code editor, and the size caps keep one broad query from flooding the bridge.
 */
function rgContent(root: string, query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'rg',
      [
        '--json',
        '--line-number',
        '--no-messages',
        '--color=never',
        '--fixed-strings',
        '--smart-case',
        '--max-filesize',
        CONTENT_MAX_FILE_BYTES,
        '--glob',
        '!node_modules',
        '--glob',
        '!.git',
        '--',
        query,
        '.'
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: MAX_BYTES, timeout: RG_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          if (error.killed) {
            reject(contentError(error))
            return
          }
          // 1 is no match; 2 with output is a partial result from an unreadable path.
          if (error.code === 1 || (error.code === 2 && stdout)) {
            resolve(stdout)
            return
          }
          reject(contentError(error))
          return
        }
        resolve(stdout)
      }
    )
  })
}

/** rg missing, a timeout, or more output than the bridge accepts, said the way the panel shows it. */
function contentError(error: Error & { code?: string | number; killed?: boolean }): Error {
  if (error.code === 'ENOENT') {
    return failed('unavailable', 'Content search needs ripgrep (rg) on this machine.')
  }
  if (error.killed) {
    return failed('timeout', 'Content search took too long; make the query more specific.')
  }
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return failed('too_large', 'Too many matches; make the query more specific.')
  }
  return error
}

async function requireFolder(workspacePath: unknown): Promise<string> {
  if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath)) {
    throw failed('invalid_params', 'workspacePath must be an absolute path')
  }
  const folder = await stat(workspacePath).catch(() => null)
  if (!folder?.isDirectory()) throw failed('unavailable', `No folder at ${workspacePath}`)
  return workspacePath
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('projects.list', async () => {
    const [projects, workspaces] = await Promise.all([
      orca.host.call('project.list', {}),
      orca.host.call('workspace.list', {})
    ])
    return {
      projects: attachWorkspaces(projects.projects, workspaces.workspaces),
      truncated: projects.truncated
    }
  })

  orca.panels.handle('files.search', async ({ workspacePath, query, limit }) => {
    if (typeof query !== 'string') throw failed('invalid_params', 'query must be a string')
    const root = await requireFolder(workspacePath)

    const list = await readFileList(root)
    const ranked = rankFiles(list.files, query, limit ?? DEFAULT_LIMIT)
    return { ...ranked, listCapped: list.capped }
  })

  orca.panels.handle('contents.search', async ({ workspacePath, query, limit }) => {
    if (typeof query !== 'string') throw failed('invalid_params', 'query must be a string')
    const root = await requireFolder(workspacePath)
    const needle = query.trim()
    if (!needle) return { matches: [], total: 0, truncated: false }

    const stdout = await rgContent(root, needle)
    return capContentMatches(parseContentMatches(stdout), limit ?? DEFAULT_LIMIT)
  })

  orca.panels.handle('file.open', async ({ workspaceId, path: relativePath }) => {
    if (typeof workspaceId !== 'string' || !workspaceId) {
      throw failed('invalid_params', 'workspaceId must be a workspace id')
    }
    if (typeof relativePath !== 'string' || !relativePath) {
      throw failed('invalid_params', 'path must be a file path')
    }

    const { workspaces } = await orca.host.call('workspace.list', {})
    const workspace = workspaces.find((candidate) => candidate.id === workspaceId)
    if (!workspace) throw failed('invalid_params', `No workspace ${workspaceId}`)

    const absolute = path.resolve(workspace.path, relativePath)
    const inside = path.relative(workspace.path, absolute)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
      throw failed('invalid_params', 'path must stay inside the workspace')
    }

    await orca.host.call('editor.open', { workspaceId, path: inside })
    // editor.open alone must not switch Orca; read the focus it left behind for the panel.
    const context = await orca.host.call('workspace.readContext', {})
    return {
      opened: true as const,
      workspaceId,
      focusedWorkspaceId: context?.workspaceId ?? null
    }
  })

  orca.panels.handle('workspace.show', async ({ workspaceId }) => {
    if (typeof workspaceId !== 'string' || !workspaceId) {
      throw failed('invalid_params', 'workspaceId must be a workspace id')
    }
    await orca.host.call('workspace.open', { workspaceId })
    return { opened: true as const }
  })

  orca.panels.handle('workspace.focused', async () => {
    const context = await orca.host.call('workspace.readContext', {})
    return { workspaceId: context?.workspaceId ?? null }
  })
}
