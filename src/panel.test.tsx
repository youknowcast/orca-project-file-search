// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'

let view: TestPanel | undefined

afterEach(async () => {
  await view?.unmount()
  view = undefined
})

const projects = {
  projects: [
    {
      projectId: 'p1',
      name: 'app',
      workspaceId: 'w1',
      workspacePath: '/work/app',
      unavailable: false
    },
    {
      projectId: 'p2',
      name: 'far',
      workspaceId: null,
      workspacePath: null,
      unavailable: true
    }
  ],
  truncated: false
}

test('searches the picked project and opens the first match on Enter', async () => {
  const opened: unknown[] = []
  const shown: unknown[] = []
  const searched: unknown[] = []
  const host = mockHost({
    requests: {
      'projects.list': projects,
      'files.search': (input) => {
        searched.push(input)
        const hit = input.query === 'pan'
        return {
          matches: hit ? [{ path: 'src/panel.tsx', score: 20 }] : [],
          total: hit ? 1 : 0,
          truncated: false,
          listCapped: false
        }
      },
      'file.open': (input) => {
        opened.push(input)
        return { opened: true, workspaceId: 'w1', focusedWorkspaceId: 'w9' }
      },
      'workspace.show': (input) => {
        shown.push(input)
        return { opened: true }
      }
    }
  })
  view = await mount(panel, { host })

  await view.type({ label: 'Search files' }, 'pan', { submit: true })

  assert.deepEqual(searched, [{ workspacePath: '/work/app', query: 'pan', limit: 100 }])
  assert.deepEqual(opened, [{ workspaceId: 'w1', path: 'src/panel.tsx' }])
  assert.ok(view.find({ text: /panel\.tsx/ }))
  assert.ok(view.find({ text: /src/ }))
  assert.ok(view.find({ text: /Opened src\/panel\.tsx in app/ }))
  assert.ok(view.find({ text: /^1 match$/ }))

  // The file opened without a workspace switch, so the panel offers one.
  await view.press({ text: 'Show workspace' })
  assert.deepEqual(shown, [{ workspaceId: 'w1' }])
  assert.equal(view.find({ text: 'Show workspace' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('no Show workspace button when editor.open already focused the workspace', async () => {
  const host = mockHost({
    requests: {
      'projects.list': projects,
      'files.search': {
        matches: [{ path: 'README.md', score: 20 }],
        total: 1,
        truncated: false,
        listCapped: false
      },
      'file.open': { opened: true, workspaceId: 'w1', focusedWorkspaceId: 'w1' }
    }
  })
  view = await mount(panel, { host })

  await view.type({ label: 'Search files' }, 'read', { submit: true })

  assert.ok(view.find({ text: /Opened README\.md in app/ }))
  assert.equal(view.find({ text: 'Show workspace' }), null)
  assert.deepEqual(view.errors, [])
})

test('searches file contents, moves with the keyboard and opens the chosen line', async () => {
  const opened: unknown[] = []
  const searched: unknown[] = []
  const host = mockHost({
    requests: {
      'projects.list': projects,
      'contents.search': (input) => {
        searched.push(input)
        return {
          matches: [
            { path: 'src/a.ts', line: 12, text: 'const TODO = 1' },
            { path: 'src/b.ts', line: 3, text: 'const later = 2' }
          ],
          total: 2,
          truncated: false
        }
      },
      'file.open': (input) => {
        opened.push(input)
        return { opened: true, workspaceId: 'w1', focusedWorkspaceId: 'w1' }
      }
    }
  })
  view = await mount(panel, { host })

  await view.select({ label: 'Search in' }, 'contents')
  await view.type({ label: 'Search contents' }, 'TODO', { submit: true })

  assert.deepEqual(searched, [{ workspacePath: '/work/app', query: 'TODO', limit: 100 }])
  assert.deepEqual(opened, [{ workspaceId: 'w1', path: 'src/a.ts' }])
  const tree = view.find({ type: 'Tree' })
  assert.ok(tree)
  assert.deepEqual(
    (tree.props.items as { key: string; label: string; description: string }[]).map((item) => [
      item.key,
      item.label,
      item.description
    ]),
    [
      ['src/a.ts:12', 'const TODO = 1', 'src/a.ts:12'],
      ['src/b.ts:3', 'const later = 2', 'src/b.ts:3']
    ]
  )
  assert.ok(view.find({ text: /^2 matching lines$/ }))

  await view.selectItem({ label: 'Matches' }, 'src/b.ts:3')
  await view.activateItem({ label: 'Matches' }, 'src/b.ts:3')

  assert.deepEqual(opened[1], { workspaceId: 'w1', path: 'src/b.ts' })
  assert.ok(view.find({ text: /Opened src\/b\.ts:3 in app/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('a remembered project with no local workspace warns instead of searching', async () => {
  const host = mockHost({
    storage: { projectId: 'p2' },
    requests: {
      'projects.list': {
        projects: [
          {
            projectId: 'p2',
            name: 'far',
            workspaceId: null,
            workspacePath: null,
            unavailable: true
          }
        ],
        truncated: false
      },
      'files.search': () => {
        throw new Error('search must not run')
      }
    }
  })
  view = await mount(panel, { host })

  assert.ok(view.find({ text: /No local workspace/ }))
  assert.ok(view.find({ text: /far/ }))
  assert.equal(view.find({ role: 'list' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})
