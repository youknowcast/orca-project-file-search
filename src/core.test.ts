// Pure logic: no host, no filesystem. `orca plugin test .` runs these with node:test.
import { assert, test } from 'orca/testing'
import {
  attachWorkspaces,
  capContentMatches,
  fuzzyScore,
  MAX_LINE_CHARS,
  parseContentMatches,
  parseFileList,
  rankFiles,
  type ProjectRef,
  type WorkspaceRef
} from './core'

const projects: ProjectRef[] = [
  { id: 'p1', name: 'zeta', hostId: 'local', path: '/w/zeta' },
  { id: 'p2', name: 'alpha', hostId: 'local', path: '/projects/alpha' },
  { id: 'p3', name: 'remote', hostId: 'ssh:box', path: '/srv/remote' },
  { id: 'p4', name: 'orphan', hostId: null, path: '/nowhere' }
]

const workspaces: WorkspaceRef[] = [
  { id: 'w-zeta', projectId: 'p1', path: '/w/zeta', hostId: 'local' },
  { id: 'w-alpha-feature', projectId: 'p2', path: '/work/alpha-feature', hostId: 'local' },
  { id: 'w-alpha-main', projectId: 'p2', path: '/work/alpha-main', hostId: 'local' },
  { id: 'w-alpha-path', projectId: 'other', path: '/projects/alpha', hostId: null },
  { id: 'w-remote', projectId: 'p3', path: '/srv/remote', hostId: 'ssh:box' },
  { id: 'w-orphan', projectId: 'someone-else', path: '/x', hostId: 'local' }
]

test('lists local projects by name with the workspace that opens their files', () => {
  const rows = attachWorkspaces(projects, workspaces)
  assert.deepEqual(
    rows.map((row) => [row.name, row.workspaceId, row.workspacePath, row.unavailable]),
    [
      ['alpha', 'w-alpha-path', '/projects/alpha', false],
      ['orphan', null, null, true],
      ['zeta', 'w-zeta', '/w/zeta', false]
    ]
  )
})

test('falls back to the first local workspace of that project when no path matches', () => {
  const rows = attachWorkspaces(
    [{ id: 'p9', name: 'nine', hostId: 'local', path: '/elsewhere' }],
    [
      { id: 'w-remote', projectId: 'p9', path: '/elsewhere', hostId: 'ssh:box' },
      { id: 'w-first', projectId: 'p9', path: '/a', hostId: 'local' },
      { id: 'w-second', projectId: 'p9', path: '/b', hostId: 'local' }
    ]
  )
  assert.equal(rows[0].workspaceId, 'w-first')
  assert.equal(rows[0].unavailable, false)
})

test('marks a project with no usable local workspace as unavailable', () => {
  const rows = attachWorkspaces(
    [{ id: 'p8', name: 'eight', hostId: 'local', path: '/eight' }],
    [{ id: 'w-ssh', projectId: 'p8', path: '/eight', hostId: 'ssh:box' }]
  )
  assert.deepEqual(rows, [
    {
      projectId: 'p8',
      name: 'eight',
      workspaceId: null,
      workspacePath: null,
      unavailable: true
    }
  ])
})

test('reads rg --files output as relative paths', () => {
  assert.deepEqual(parseFileList('src/a.ts\r\n./src/b.ts\n\nsrc/c.ts\n'), [
    'src/a.ts',
    'src/b.ts',
    'src/c.ts'
  ])
  assert.deepEqual(parseFileList(''), [])
})

test('a basename match beats the same match in a directory name', () => {
  const inDirectory = fuzzyScore('panel/readme.md', 'panel')
  const inBasename = fuzzyScore('docs/panel.md', 'panel')
  assert.ok(inDirectory !== null && inBasename !== null)
  assert.ok(inBasename > inDirectory)
})

test('a match at a segment start beats a match inside a word', () => {
  const afterSeparator = fuzzyScore('src/foo_panel.tsx', 'panel')
  const insideWord = fuzzyScore('src/foopanel.tsx', 'panel')
  assert.ok(afterSeparator !== null && insideWord !== null)
  assert.ok(afterSeparator > insideWord)
})

test('a basename match beats a scattered path match', () => {
  const base = fuzzyScore('src/panel.tsx', 'panel')
  const scattered = fuzzyScore('src/components/app-panel-list.tsx', 'panel')
  assert.ok(base !== null && scattered !== null)
  assert.ok(base > scattered)
})

test('matches case-insensitively and rejects a non-subsequence', () => {
  assert.equal(fuzzyScore('SRC/Panel.TSX', 'panel'), fuzzyScore('src/panel.tsx', 'panel'))
  assert.equal(fuzzyScore('src/main.ts', 'xyz'), null)
})

test('an empty query returns no matches', () => {
  assert.equal(fuzzyScore('src/panel.tsx', ''), null)
  assert.deepEqual(rankFiles(['src/panel.tsx', 'src/main.ts'], ''), {
    matches: [],
    total: 0,
    truncated: false
  })
  assert.deepEqual(rankFiles(['src/panel.tsx', 'src/main.ts'], '   '), {
    matches: [],
    total: 0,
    truncated: false
  })
})

test('ranks the best matches first and reports the total before the limit', () => {
  const files = ['src/panel.tsx', 'src/panels/list.tsx', 'docs/panel.md', 'src/main.ts']
  const all = rankFiles(files, 'panel', 10)
  assert.equal(all.total, 3)
  assert.equal(all.truncated, false)
  assert.deepEqual(all.matches.map((match) => match.path).sort(), [
    'docs/panel.md',
    'src/panel.tsx',
    'src/panels/list.tsx'
  ])

  const capped = rankFiles(files, 'panel', 2)
  assert.equal(capped.matches.length, 2)
  assert.equal(capped.total, 3)
  assert.equal(capped.truncated, true)
})

const rgEvent = (value: unknown): string => JSON.stringify(value)

test('reads rg --json match events as path, line and text', () => {
  const stdout = [
    rgEvent({ type: 'begin', data: { path: { text: 'src/a.ts' } } }),
    rgEvent({
      type: 'match',
      data: {
        path: { text: 'src/a.ts' },
        lines: { text: 'const value = 1\n' },
        line_number: 4
      }
    }),
    rgEvent({
      type: 'match',
      data: {
        path: { text: './src/b.ts' },
        lines: { text: 'needle\tvalue\r\n' },
        line_number: 2
      }
    }),
    rgEvent({ type: 'end', data: {} }),
    'not json',
    ''
  ].join('\n')
  assert.deepEqual(parseContentMatches(stdout), [
    { path: 'src/a.ts', line: 4, text: 'const value = 1' },
    { path: 'src/b.ts', line: 2, text: 'needle  value' }
  ])
})

test('leaves out content events that are not a UTF-8 match line', () => {
  const stdout = [
    rgEvent({
      type: 'match',
      data: { path: { bytes: 'AAAA' }, lines: { text: 'x\n' }, line_number: 1 }
    }),
    rgEvent({
      type: 'match',
      data: { path: { text: 'a.ts' }, lines: {}, line_number: 1 }
    }),
    rgEvent({
      type: 'match',
      data: { path: { text: 'a.ts' }, lines: { text: 'x\n' } }
    })
  ].join('\n')
  assert.deepEqual(parseContentMatches(stdout), [])
})

test('bounds a long matching line and keeps its start', () => {
  const stdout = rgEvent({
    type: 'match',
    data: {
      path: { text: 'a.ts' },
      lines: { text: `${'x'.repeat(MAX_LINE_CHARS + 50)}\n` },
      line_number: 1
    }
  })
  const [match] = parseContentMatches(stdout)
  assert.equal(match.text.length, MAX_LINE_CHARS)
  assert.ok(match.text.endsWith('…'))
  assert.ok(match.text.startsWith('xxxx'))
})

test('orders content matches by path then line and reports the total before the limit', () => {
  const matches = [
    { path: 'b.ts', line: 2, text: 'b' },
    { path: 'a.ts', line: 9, text: 'a9' },
    { path: 'a.ts', line: 3, text: 'a3' }
  ]
  const capped = capContentMatches(matches, 2)
  assert.deepEqual(
    capped.matches.map((match) => [match.path, match.line]),
    [
      ['a.ts', 3],
      ['a.ts', 9]
    ]
  )
  assert.equal(capped.total, 3)
  assert.equal(capped.truncated, true)
  assert.deepEqual(capContentMatches([], 10), {
    matches: [],
    total: 0,
    truncated: false
  })
})
