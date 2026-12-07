// No build step: Orca strips the types and compiles the JSX when the panel loads. The panel draws
// and remembers; src/worker.ts reads the filesystem and opens the file.
import {
  atom,
  Button,
  Callout,
  EmptyState,
  Heading,
  Input,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  update,
  type PanelContext
} from 'orca'
import type { ProjectEntry, SearchAnswer } from './protocol'

const DEBOUNCE_MS = 120
const LIMIT = 100

/** Every local project, or null while loading. */
const projects = atom<ProjectEntry[] | null>(null)
const projectError = atom<string | null>(null)
/** The last project picked, kept in the plugin's storage across panel runs. */
const projectId = atom('projectId', '', { persist: 'storage' })
const query = atom('')
/** The answer, tagged with the query it answers so a stale one is never shown or opened. */
const results = atom<{ query: string; answer: SearchAnswer } | null>(null)
const searching = atom(false)
const searchError = atom<string | null>(null)
const openError = atom<string | null>(null)
const showError = atom<string | null>(null)
/** Where the file was opened and which workspace Orca has focused now. */
type Opened = {
  path: string
  projectName: string
  workspaceId: string
  focusedWorkspaceId: string | null
}
const opened = atom<Opened | null>(null)
const opening = atom(false)

let debounce: ReturnType<typeof setTimeout> | undefined
let generation = 0

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function selected(entries: ProjectEntry[] | null, id: string): ProjectEntry | undefined {
  return entries?.find((entry) => entry.projectId === id)
}

async function loadProjects(): Promise<void> {
  set(projectError, null)
  try {
    const answer = await plugin.request('projects.list')
    set(projects, answer.projects)
    const remembered = selected(answer.projects, read(projectId))
    const entry =
      remembered && !remembered.unavailable
        ? remembered
        : answer.projects.find((candidate) => !candidate.unavailable)
    if (!entry) return
    set(projectId, entry.projectId)
    await search(read(query), entry.workspacePath)
  } catch (error) {
    set(projectError, messageOf(error))
  }
}

/** The one place results come from, with the generation guard that drops an older answer. */
async function search(text: string, workspacePath: string | null): Promise<void> {
  const token = ++generation
  const needle = text.trim()
  set(opened, null)
  if (!needle || !workspacePath) {
    set(results, null)
    set(searching, false)
    set(searchError, null)
    return
  }
  set(searching, true)
  set(searchError, null)
  try {
    const answer = await plugin.request('files.search', {
      workspacePath,
      query: needle,
      limit: LIMIT
    })
    if (token === generation) set(results, { query: needle, answer })
  } catch (error) {
    if (token === generation) {
      set(results, null)
      set(searchError, messageOf(error))
    }
  } finally {
    if (token === generation) set(searching, false)
  }
}

/** Typing waits a moment; picking a project and pressing Enter search at once. */
function schedule(text: string): void {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => {
    debounce = undefined
    const entry = selected(read(projects), read(projectId))
    void search(text, entry?.workspacePath ?? null)
  }, DEBOUNCE_MS)
}

function choose(id: string): void {
  set(projectId, id)
  const entry = selected(read(projects), id)
  void search(read(query), entry?.workspacePath ?? null)
}

async function open(entry: ProjectEntry, file: string): Promise<void> {
  if (!entry.workspaceId) return
  set(opening, true)
  set(openError, null)
  set(showError, null)
  try {
    const answer = await plugin.request('file.open', { workspaceId: entry.workspaceId, path: file })
    set(opened, {
      path: file,
      projectName: entry.name,
      workspaceId: answer.workspaceId,
      focusedWorkspaceId: answer.focusedWorkspaceId
    })
  } catch (error) {
    set(openError, messageOf(error))
  } finally {
    set(opening, false)
  }
}

/** Switches Orca to the workspace only when the owner presses the button. */
async function showWorkspace(workspaceId: string): Promise<void> {
  set(showError, null)
  try {
    await plugin.request('workspace.show', { workspaceId })
    update(opened, (previous) =>
      previous && previous.workspaceId === workspaceId
        ? { ...previous, focusedWorkspaceId: workspaceId }
        : previous
    )
  } catch (error) {
    set(showError, messageOf(error))
  }
}

/** Enter opens the first match of what was typed, searching first when that answer is not in yet. */
function submit(text: string): void {
  if (debounce) clearTimeout(debounce)
  debounce = undefined
  set(query, text)
  const entry = selected(read(projects), read(projectId))
  if (!entry?.workspaceId) return
  const needle = text.trim()
  if (!needle) return
  const ready = read(results)
  if (ready && ready.query === needle && ready.answer.matches.length > 0) {
    void open(entry, ready.answer.matches[0].path)
    return
  }
  void search(text, entry.workspacePath).then(() => {
    const answer = read(results)
    if (answer && answer.query === needle && answer.answer.matches.length > 0) {
      void open(entry, answer.answer.matches[0].path)
    }
  })
}

function nameOf(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1)
}

function parentOf(file: string): string {
  const cut = file.lastIndexOf('/')
  return cut === -1 ? '' : file.slice(0, cut)
}

/** Runs once before the first render; the cleanup ends the debounce with the panel. */
export function setup(_ctx: PanelContext): () => void {
  void loadProjects()
  return () => {
    if (debounce) clearTimeout(debounce)
    generation += 1
  }
}

export default function Panel() {
  const entries = read(projects)
  const id = read(projectId)
  const entry = selected(entries, id)
  const text = read(query)
  const ready = read(results)
  const needle = text.trim()
  const busy = read(searching)
  const busyOpening = read(opening)
  const projectFailure = read(projectError)
  const searchFailure = read(searchError)
  const openFailure = read(openError)
  const showFailure = read(showError)
  const justOpened = read(opened)
  const current = ready && ready.query === needle ? ready.answer : null

  const count = busy
    ? 'Searching…'
    : !needle
      ? 'Type part of a file name.'
      : current
        ? `${current.total} match${current.total === 1 ? '' : 'es'}${
            current.truncated ? ` · first ${current.matches.length}` : ''
          }${current.listCapped ? ' · file list capped' : ''}`
        : ''

  return (
    <Stack gap="md">
      <Heading level={2}>Project Files</Heading>

      {projectFailure ? (
        <Callout tone="danger" title="Cannot list projects">
          {projectFailure}
        </Callout>
      ) : null}

      {entries === null && !projectFailure ? <Spinner label="Loading projects" /> : null}

      {entries?.length === 0 ? (
        <EmptyState
          title="No local projects"
          description="Add a repository or folder to Orca, then reopen this panel."
          icon="folder"
        />
      ) : null}

      {entries && entries.length > 0 ? (
        <Select
          label="Project"
          value={id}
          placeholder="Choose a project"
          options={entries.slice(0, 500).map((project) => ({
            value: project.projectId,
            label: project.unavailable ? `${project.name} (no local workspace)` : project.name,
            disabled: project.unavailable
          }))}
          onChange={choose}
        />
      ) : null}

      {entry?.unavailable ? (
        <Callout tone="warning" title="No local workspace">
          Orca has no workspace on this computer for {entry.name}. Open the project once, then
          reopen this panel.
        </Callout>
      ) : null}

      <Input
        label="Search files"
        type="search"
        value={text}
        placeholder="Part of a path, e.g. panel.tsx"
        disabled={!entry || entry.unavailable}
        onChange={(value) => {
          set(query, value)
          schedule(value)
        }}
        onSubmit={submit}
      />

      <Row justify="between" align="center">
        <Text muted size="xs">
          {count}
        </Text>
        {busy ? <Spinner label="Searching" labelHidden /> : null}
      </Row>

      {searchFailure ? (
        <Callout tone="danger" title="Search failed">
          {searchFailure}
        </Callout>
      ) : null}

      {openFailure ? (
        <Callout tone="danger" title="Cannot open the file">
          {openFailure}
        </Callout>
      ) : null}

      {justOpened ? (
        <Stack gap="xs">
          <Text muted size="xs">
            Opened {justOpened.path} in {justOpened.projectName}
          </Text>
          {justOpened.focusedWorkspaceId !== justOpened.workspaceId ? (
            <Button
              variant="outline"
              size="xs"
              icon="folder"
              onPress={() => void showWorkspace(justOpened.workspaceId)}
            >
              Show workspace
            </Button>
          ) : null}
        </Stack>
      ) : null}

      {showFailure ? (
        <Callout tone="danger" title="Cannot show the workspace">
          {showFailure}
        </Callout>
      ) : null}

      {current && current.matches.length > 0 && entry?.workspaceId ? (
        <List label="Matches">
          {current.matches.map((match) => (
            <ListItem
              key={match.path}
              icon="file"
              title={nameOf(match.path)}
              description={parentOf(match.path)}
              disabled={busyOpening}
              onPress={() => void open(entry, match.path)}
            />
          ))}
        </List>
      ) : null}

      {entry && needle && !busy && !searchFailure && current?.matches.length === 0 ? (
        <EmptyState
          title="No matching files"
          description="Try a shorter query, like the file name alone."
          icon="search"
        />
      ) : null}
    </Stack>
  )
}
