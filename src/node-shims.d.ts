// Minimal Node typings for what src/worker.ts and the tests import. Orca's generated types do not
// ship @types/node, so without this `npx tsc -p .` cannot resolve these modules at all.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { cwd?: string; encoding?: 'utf8'; maxBuffer?: number; timeout?: number },
    callback: (
      error: (Error & { code?: string | number; killed?: boolean }) | null,
      stdout: string,
      stderr: string
    ) => void
  ): void
}

declare module 'node:fs/promises' {
  export type Dirent = { name: string; isDirectory(): boolean; isFile(): boolean }
  export function readdir(dir: string, options: { withFileTypes: true }): Promise<Dirent[]>
  export function stat(target: string): Promise<{ isDirectory(): boolean }>
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(dir: string, options?: { recursive?: boolean }): Promise<unknown>
  export function writeFile(file: string, data: string): Promise<void>
  export function rm(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}

declare module 'node:os' {
  export function tmpdir(): string
}

declare module 'node:path' {
  const path: {
    join(...parts: string[]): string
    resolve(...parts: string[]): string
    relative(from: string, to: string): string
    isAbsolute(target: string): boolean
    sep: string
  }
  export default path
}
