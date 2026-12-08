// Drivers for src/worker.ts: the real rg/fs path against a temp folder, and the host calls Orca checks.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
})

async function tempFolder(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'project-files-'))
  cleanup = () => rm(root, { recursive: true, force: true })
  return root
}

function hasRipgrep(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('rg', ['--version'], {}, (error) => resolve(!error))
  })
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'no error'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

test('lists local projects with the workspace that opens them', async () => {
  const host = mockHost({
    results: {
      'project.list': {
        projects: [
          { id: 'p2', name: 'beta', kind: 'git', hostId: 'local', path: '/w/beta' },
          { id: 'p1', name: 'alpha', kind: 'git', hostId: 'local', path: '/w/alpha' },
          { id: 'p3', name: 'far', kind: 'git', hostId: 'ssh:box', path: '/srv/far' }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          { id: 'w-b', kind: 'worktree', name: 'beta', projectId: 'p2', path: '/w/beta', branch: 'main', hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const answer = await worker.request('projects.list')
  assert.deepEqual(
    answer.projects.map((project) => [project.name, project.workspaceId, project.unavailable]),
    [
      ['alpha', null, true],
      ['beta', 'w-b', false]
    ]
  )
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('finds files with rg and answers from a short cache', async () => {
  const root = await tempFolder()
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', 'panel.tsx'), '')
  await writeFile(path.join(root, 'src', 'main.ts'), '')
  await writeFile(path.join(root, 'README.md'), '')

  const worker = await mountWorker(main, { host: mockHost() })
  const found = await worker.request('files.search', { workspacePath: root, query: 'pan' })
  assert.deepEqual(found.matches.map((match) => match.path), ['src/panel.tsx'])
  assert.equal(found.total, 1)
  assert.equal(found.truncated, false)
  assert.equal(found.listCapped, false)

  // Written after the first listing: the cache hides it for about 30 s.
  await writeFile(path.join(root, 'src', 'paneltwo.ts'), '')
  const cached = await worker.request('files.search', { workspacePath: root, query: 'pan' })
  assert.equal(cached.total, 1)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('leaves out files the project ignores, while ripgrep is the lister', async () => {
  // The fs fallback only skips .git and node_modules, so this holds on the rg path alone.
  if (!(await hasRipgrep())) return
  const root = await tempFolder()
  await mkdir(path.join(root, '.git'), { recursive: true })
  await writeFile(path.join(root, '.gitignore'), 'secret/\n*.log\n')
  await mkdir(path.join(root, 'secret'), { recursive: true })
  await writeFile(path.join(root, 'secret', 'token.ts'), '')
  await writeFile(path.join(root, 'debug.log'), '')
  await writeFile(path.join(root, 'tokenizer.ts'), '')

  const worker = await mountWorker(main, { host: mockHost() })
  const answer = await worker.request('files.search', { workspacePath: root, query: 'token' })
  assert.deepEqual(answer.matches.map((match) => match.path), ['tokenizer.ts'])
  await worker.deactivate()
})

test('finds matching lines and leaves out ignored, binary, huge and node_modules files', async () => {
  if (!(await hasRipgrep())) return
  const root = await tempFolder()
  await mkdir(path.join(root, '.git'), { recursive: true })
  await mkdir(path.join(root, 'src'), { recursive: true })
  await mkdir(path.join(root, 'ignored'), { recursive: true })
  await mkdir(path.join(root, 'node_modules'), { recursive: true })
  await writeFile(path.join(root, '.gitignore'), 'ignored/\n')
  await writeFile(path.join(root, 'src', 'a.ts'), 'first\nconst needle = 1\n')
  await writeFile(path.join(root, 'src', 'b.ts'), 'needle again\n')
  await writeFile(path.join(root, 'src', 'c.ts'), 'NEEDLE upper\n')
  await writeFile(path.join(root, 'ignored', 'c.ts'), 'needle\n')
  await writeFile(path.join(root, 'node_modules', 'x.js'), 'needle\n')
  await writeFile(path.join(root, 'binary.bin'), 'needle\u0000more')
  await writeFile(path.join(root, 'huge.txt'), `${'x'.repeat(2 * 1024 * 1024)}\nneedle\n`)

  const worker = await mountWorker(main, { host: mockHost() })
  const answer = await worker.request('contents.search', {
    workspacePath: root,
    query: 'needle'
  })
  assert.deepEqual(
    answer.matches.map((match) => [match.path, match.line, match.text]),
    [
      ['src/a.ts', 2, 'const needle = 1'],
      ['src/b.ts', 1, 'needle again'],
      ['src/c.ts', 1, 'NEEDLE upper']
    ]
  )
  assert.equal(answer.total, 3)
  assert.equal(answer.truncated, false)

  const capped = await worker.request('contents.search', {
    workspacePath: root,
    query: 'needle',
    limit: 2
  })
  assert.equal(capped.matches.length, 2)
  assert.equal(capped.total, 3)
  assert.equal(capped.truncated, true)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('an empty content query searches nothing and a bad folder is refused', async () => {
  const root = await tempFolder()
  const worker = await mountWorker(main, { host: mockHost() })
  assert.deepEqual(
    await worker.request('contents.search', { workspacePath: root, query: '  ' }),
    { matches: [], total: 0, truncated: false }
  )
  const missing = path.join(tmpdir(), 'project-files-no-content-12345')
  assert.equal(
    await codeOf(
      worker.request('contents.search', { workspacePath: missing, query: 'a' })
    ),
    'unavailable'
  )
  assert.equal(
    await codeOf(
      worker.request('contents.search', { workspacePath: 'relative', query: 'a' })
    ),
    'invalid_params'
  )
  await worker.deactivate()
})

test('an empty query asks for nothing and answers nothing', async () => {
  const root = await tempFolder()
  await writeFile(path.join(root, 'panel.tsx'), '')
  const worker = await mountWorker(main, { host: mockHost() })
  const answer = await worker.request('files.search', { workspacePath: root, query: '  ' })
  assert.deepEqual(answer.matches, [])
  assert.equal(answer.total, 0)
  assert.equal(answer.truncated, false)
  await worker.deactivate()
})

test('answers unavailable for a folder that is not there', async () => {
  const worker = await mountWorker(main, { host: mockHost() })
  const missing = path.join(tmpdir(), 'project-files-does-not-exist-12345')
  assert.equal(
    await codeOf(worker.request('files.search', { workspacePath: missing, query: 'a' })),
    'unavailable'
  )
  await worker.deactivate()
})

function workspaceHost(root: string) {
  return mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'app',
            projectId: 'p1',
            path: root,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'workspace.open': { opened: true },
      'workspace.readContext': {
        workspaceId: 'w9',
        branch: 'main',
        displayName: 'elsewhere',
        terminals: []
      }
    }
  })
}

test('opens the file without switching workspace and reports the focus', async () => {
  const root = await tempFolder()
  const host = workspaceHost(root)
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('file.open', { workspaceId: 'w1', path: 'src/panel.tsx' }), {
    opened: true,
    workspaceId: 'w1',
    focusedWorkspaceId: 'w9'
  })
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(host.callsOf('editor.open'), [{ workspaceId: 'w1', path: 'src/panel.tsx' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('workspace.show switches Orca to that workspace on request', async () => {
  const root = await tempFolder()
  const host = workspaceHost(root)
  const worker = await mountWorker(main, { host })
  assert.deepEqual(await worker.request('workspace.show', { workspaceId: 'w1' }), { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'w1' }])
  assert.deepEqual(host.callsOf('editor.open'), [])
  await worker.deactivate()
})

test('workspace.focused reads the focused workspace', async () => {
  const root = await tempFolder()
  const worker = await mountWorker(main, { host: workspaceHost(root) })
  assert.deepEqual(await worker.request('workspace.focused'), { workspaceId: 'w9' })
  await worker.deactivate()
})

test('refuses a path that leaves the workspace', async () => {
  const root = await tempFolder()
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'w1', kind: 'folder', name: 'app', projectId: 'p1', path: root, branch: null, hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host })
  assert.equal(
    await codeOf(worker.request('file.open', { workspaceId: 'w1', path: '../outside.ts' })),
    'invalid_params'
  )
  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(host.callsOf('editor.open').length, 0)
  await worker.deactivate()
})
