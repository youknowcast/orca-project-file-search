// No build step: Orca strips the types and compiles the JSX when the panel loads. The panel draws
// and remembers; src/worker.ts reads the filesystem and opens the file.
import {
  atom,
  Button,
  Callout,
  EmptyState,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  Tree,
  update,
  type PanelContext
} from 'orca'
import type { ContentMatch, ProjectEntry } from './protocol'

const DEBOUNCE_MS = 120
const LIMIT = 100

type Mode = 'files' | 'contents'
/** One row of either mode, so the tree and the open path do not branch on the mode. */
type ShowMatch = {
  key: string
  path: string
  line: number | null
  title: string
  description: string
}
type Results = {
  mode: Mode
  query: string
  matches: ShowMatch[]
  total: number
  truncated: boolean
  listCapped: boolean
}

/** Every local project, or null while loading. */
const projects = atom<ProjectEntry[] | null>(null)
const projectError = atom<string | null>(null)
/** The last project picked, kept in the plugin's storage across panel runs. */
const projectId = atom('projectId', '', { persist: 'storage' })
/** File names or file contents; the last choice is remembered too. */
const mode = atom<Mode>('searchMode', 'files', { persist: 'storage' })
const query = atom('')
/** The answer, tagged with the query and mode it answers so a stale one is never shown or opened. */
const results = atom<Results | null>(null)
/** The highlighted row, by its key, so Enter opens what the keyboard points at. */
const selection = atom<string | null>(null)
const searching = atom(false)
const searchError = atom<string | null>(null)
const openError = atom<string | null>(null)
const showError = atom<string | null>(null)
/** Where the file was opened and which workspace Orca has focused now. */
type Opened = {
  path: string
  line: number | null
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

function currentMode(): Mode {
  return read(mode) === 'contents' ? 'contents' : 'files'
}

function selected(entries: ProjectEntry[] | null, id: string): ProjectEntry | undefined {
  return entries?.find((entry) => entry.projectId === id)
}

function nameOf(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1)
}

function parentOf(file: string): string {
  const cut = file.lastIndexOf('/')
  return cut === -1 ? '' : file.slice(0, cut)
}

function fileMatch(path: string): ShowMatch {
  return { key: path, path, line: null, title: nameOf(path), description: parentOf(path) }
}

function contentMatch(match: ContentMatch): ShowMatch {
  const at = `${match.path}:${match.line}`
  return { key: at, path: match.path, line: match.line, title: match.text, description: at }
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
    await search(read(query), entry.workspacePath, currentMode())
  } catch (error) {
    set(projectError, messageOf(error))
  }
}

/** The one place results come from, with the generation guard that drops an older answer. */
async function search(
  text: string,
  workspacePath: string | null,
  searchMode: Mode
): Promise<void> {
  const token = ++generation
  const needle = text.trim()
  set(opened, null)
  if (!needle || !workspacePath) {
    set(results, null)
    set(selection, null)
    set(searching, false)
    set(searchError, null)
    return
  }
  set(searching, true)
  set(searchError, null)
  try {
    let next: Results
    if (searchMode === 'files') {
      const answer = await plugin.request('files.search', {
        workspacePath,
        query: needle,
        limit: LIMIT
      })
      if (token !== generation) return
      next = {
        mode: 'files',
        query: needle,
        matches: answer.matches.map((match) => fileMatch(match.path)),
        total: answer.total,
        truncated: answer.truncated,
        listCapped: answer.listCapped
      }
    } else {
      const answer = await plugin.request('contents.search', {
        workspacePath,
        query: needle,
        limit: LIMIT
      })
      if (token !== generation) return
      next = {
        mode: 'contents',
        query: needle,
        matches: answer.matches.map(contentMatch),
        total: answer.total,
        truncated: answer.truncated,
        listCapped: false
      }
    }
    set(results, next)
    set(selection, next.matches[0]?.key ?? null)
  } catch (error) {
    if (token === generation) {
      set(results, null)
      set(selection, null)
      set(searchError, messageOf(error))
    }
  } finally {
    if (token === generation) set(searching, false)
  }
}

/** Typing waits a moment; picking a project or mode and pressing Enter search at once. */
function schedule(text: string): void {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => {
    debounce = undefined
    const entry = selected(read(projects), read(projectId))
    void search(text, entry?.workspacePath ?? null, currentMode())
  }, DEBOUNCE_MS)
}

function choose(id: string): void {
  if (debounce) clearTimeout(debounce)
  debounce = undefined
  set(projectId, id)
  const entry = selected(read(projects), id)
  void search(read(query), entry?.workspacePath ?? null, currentMode())
}

function chooseMode(next: Mode): void {
  if (debounce) clearTimeout(debounce)
  debounce = undefined
  set(mode, next)
  set(results, null)
  set(selection, null)
  set(opened, null)
  const entry = selected(read(projects), read(projectId))
  void search(read(query), entry?.workspacePath ?? null, next)
}

function pickMatch(matches: ShowMatch[], key: string | null): ShowMatch | undefined {
  return matches.find((match) => match.key === key) ?? matches[0]
}

async function open(entry: ProjectEntry, match: ShowMatch): Promise<void> {
  if (!entry.workspaceId) return
  set(opening, true)
  set(openError, null)
  set(showError, null)
  try {
    const answer = await plugin.request('file.open', {
      workspaceId: entry.workspaceId,
      path: match.path
    })
    set(opened, {
      path: match.path,
      line: match.line,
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

/** Enter opens the highlighted match of what was typed, searching first when that answer is not in yet. */
function submit(text: string): void {
  if (debounce) clearTimeout(debounce)
  debounce = undefined
  set(query, text)
  const entry = selected(read(projects), read(projectId))
  if (!entry?.workspaceId) return
  const needle = text.trim()
  if (!needle) return
  const searchMode = currentMode()
  const ready = read(results)
  if (
    ready &&
    ready.query === needle &&
    ready.mode === searchMode &&
    ready.matches.length > 0
  ) {
    const match = pickMatch(ready.matches, read(selection))
    if (match) void open(entry, match)
    return
  }
  void search(text, entry.workspacePath, searchMode).then(() => {
    const answer = read(results)
    if (
      answer &&
      answer.query === needle &&
      answer.mode === searchMode &&
      answer.matches.length > 0
    ) {
      const match = pickMatch(answer.matches, read(selection))
      if (match) void open(entry, match)
    }
  })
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
  const searchMode: Mode = read(mode) === 'contents' ? 'contents' : 'files'
  const ready = read(results)
  const needle = text.trim()
  const busy = read(searching)
  const busyOpening = read(opening)
  const projectFailure = read(projectError)
  const searchFailure = read(searchError)
  const openFailure = read(openError)
  const showFailure = read(showError)
  const justOpened = read(opened)
  const current =
    ready && ready.query === needle && ready.mode === searchMode ? ready : null
  const highlighted = read(selection)
  const searchingFiles = searchMode === 'files'

  const count = busy
    ? 'Searching…'
    : !needle
      ? searchingFiles
        ? 'Type part of a file name.'
        : 'Type text to find in file contents.'
      : current
        ? `${current.total} ${
            searchingFiles ? 'match' : 'matching line'
          }${current.total === 1 ? '' : 's'}${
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

      {entries && entries.length > 0 ? (
        <Select
          label="Search in"
          value={searchMode}
          options={[
            { value: 'files', label: 'File names' },
            { value: 'contents', label: 'File contents' }
          ]}
          disabled={!entry || entry.unavailable}
          onChange={(value) => chooseMode(value === 'contents' ? 'contents' : 'files')}
        />
      ) : null}

      {entry?.unavailable ? (
        <Callout tone="warning" title="No local workspace">
          Orca has no workspace on this computer for {entry.name}. Open the project once, then
          reopen this panel.
        </Callout>
      ) : null}

      <Input
        label={searchingFiles ? 'Search files' : 'Search contents'}
        type="search"
        value={text}
        placeholder={
          searchingFiles ? 'Part of a path, e.g. panel.tsx' : 'Text to find, e.g. TODO'
        }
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
        {busy ? (
          <Spinner label="Searching" labelHidden />
        ) : current && current.matches.length > 0 ? (
          <Text muted size="xs">
            ↑↓ move · Enter open
          </Text>
        ) : null}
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
            {`Opened ${justOpened.path}${
              justOpened.line === null ? '' : `:${justOpened.line}`
            } in ${justOpened.projectName}`}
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
        <Tree
          label="Matches"
          items={current.matches.map((match) => ({
            key: match.key,
            label: match.title,
            description: match.description || undefined,
            icon: searchingFiles ? 'file' : 'file-text',
            disabled: busyOpening
          }))}
          selected={highlighted ?? undefined}
          maxHeight="lg"
          onSelect={(item) => set(selection, item.key)}
          onAction={(item) => {
            const match = current.matches.find((candidate) => candidate.key === item.key)
            if (match) void open(entry, match)
          }}
        />
      ) : null}

      {entry && needle && !busy && !searchFailure && current?.matches.length === 0 ? (
        <EmptyState
          title={searchingFiles ? 'No matching files' : 'No matching lines'}
          description={
            searchingFiles
              ? 'Try a shorter query, like the file name alone.'
              : 'Try a shorter query, or switch to File names.'
          }
          icon="search"
        />
      ) : null}
    </Stack>
  )
}
