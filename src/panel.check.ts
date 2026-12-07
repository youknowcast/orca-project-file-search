// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
import { defineCheck, hostError } from 'orca/testing'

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

const hostProjects = {
  projects: [
    { id: 'p1', name: 'app', kind: 'git', hostId: 'local', path: '/work/app' },
    { id: 'p2', name: 'far', kind: 'git', hostId: 'ssh:box', path: '/srv/far' }
  ],
  truncated: false
}

export default defineCheck({
  noProjects: {
    results: {
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  projects: {
    results: {
      'project.list': hostProjects,
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'worktree',
            name: 'app',
            projectId: 'p1',
            path: '/work/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  },
  projectError: {
    results: {
      'project.list': () => {
        throw hostError('unavailable', 'Orca is still starting')
      }
    }
  }
})
