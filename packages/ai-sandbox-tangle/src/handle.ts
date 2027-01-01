/**
 * SandboxHandle backed by a Tangle cloud sandbox through `@tangle-network/sandbox`.
 *
 * File reads and writes use the SDK filesystem API. Binary reads download to a
 * host temp file because `fs.download` writes a local path. Commands use
 * `exec` and `process.spawn`. The process handle has no writable stdin, so
 * `writableStdin` is false. `kill()` is implemented, but `killableProcesses`
 * stays false until a live sandbox shows that a background child stops.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  UnsupportedCapabilityError,
  createExecBackedGit,
} from '@tanstack/ai-sandbox'
import type {
  ExecResult as TangleExecResult,
  FileInfo,
  Process,
  SandboxInstance,
} from '@tangle-network/sandbox'
import type {
  ExecResult,
  ProcessOptions,
  SandboxCapabilities,
  SandboxChannel,
  SandboxFsOptions,
  SandboxFsStat,
  SandboxHandle,
  SnapshotRef,
  SpawnHandle,
} from '@tanstack/ai-sandbox'

export const TANGLE_CAPS: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: true,
  backgroundProcesses: true,
  writableStdin: false,
  // Not measured against a live sandbox. The SDK documents `kill({ tree })`,
  // but the repo keeps this flag false until a kill is observed.
  killableProcesses: false,
  snapshots: true,
  networkPolicy: true,
  durableFilesystem: true,
  fork: true,
}

/** Default workspace root. Relative Tangle paths resolve from this directory. */
export const DEFAULT_WORKDIR = '/home/agent'

/** SDK exec limit. The default is 30 seconds, which is too short for setup. */
export const MAX_EXEC_TIMEOUT_MS = 60 * 60_000

const LSTAT_MISSING = '__TANSTACK_LSTAT_MISSING__'

function q(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function lstatCommand(path: string): string {
  return `tanstack_lstat_path=${q(path)}; tanstack_lstat_output=$(stat -c '%f:%s' -- "$tanstack_lstat_path" 2>&1); tanstack_lstat_status=$?; if [ "$tanstack_lstat_status" -eq 0 ]; then printf '%s\n' "$tanstack_lstat_output"; else tanstack_lstat_missing() { tanstack_missing_path=$1; case "$tanstack_missing_path" in /|.) return 1 ;; */*) tanstack_parent=${'$'}{tanstack_missing_path%/*}; tanstack_name=${'$'}{tanstack_missing_path##*/}; [ -n "$tanstack_parent" ] || tanstack_parent=/ ;; *) tanstack_parent=.; tanstack_name=$tanstack_missing_path ;; esac; tanstack_parent_mode=$(stat -L -c '%f' -- "$tanstack_parent" 2>/dev/null); tanstack_parent_status=$?; if [ "$tanstack_parent_status" -ne 0 ]; then tanstack_lstat_missing "$tanstack_parent"; else case "$tanstack_parent_mode" in 4[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) case "$tanstack_parent" in /*) tanstack_find_parent=$tanstack_parent ;; *) tanstack_find_parent=./$tanstack_parent ;; esac; tanstack_match=$(find -H "$tanstack_find_parent" -mindepth 1 -maxdepth 1 -exec sh -c 'tanstack_target=$1; shift; for tanstack_candidate do [ "${'$'}{tanstack_candidate##*/}" = "$tanstack_target" ] && { printf 1; exit 0; }; done; exit 0' sh "$tanstack_name" '{}' + 2>/dev/null); tanstack_find_status=$?; [ "$tanstack_find_status" -eq 0 ] && [ -z "$tanstack_match" ] ;; *) return 1 ;; esac; fi; }; if tanstack_lstat_missing "$tanstack_lstat_path"; then printf '%s' '${LSTAT_MISSING}'; else printf '%s\n' "$tanstack_lstat_output" >&2; exit "$tanstack_lstat_status"; fi; fi`
}

function parseLstatOutput(output: string): SandboxFsStat {
  const fields = /^(?<mode>[0-9a-fA-F]{4}):(?<size>\d+)\n?$/.exec(output)
  const mode = fields?.groups?.mode
  const size = fields?.groups?.size
  if (!mode || !size) throw new Error(`invalid lstat output: ${output}`)
  const parsedMode = Number.parseInt(mode, 16)
  const parsedSize = Number(size)
  if (
    !Number.isSafeInteger(parsedMode) ||
    !Number.isSafeInteger(parsedSize) ||
    parsedSize < 0
  ) {
    throw new Error(`invalid lstat output: ${output}`)
  }
  const type = parsedMode & 0xf000
  if (type === 0x8000)
    return { type: 'file', mode: parsedMode, size: parsedSize }
  if (type === 0x4000) return { type: 'dir', mode: parsedMode }
  if (type === 0xa000) return { type: 'symlink', mode: parsedMode }
  return { type: 'other', mode: parsedMode }
}

/**
 * Tangle restore needs both the source sandbox id and the snapshot id.
 * The TanStack snapshot ref has one id, so the provider stores both.
 */
export function encodeSnapshotRef(
  sandboxId: string,
  snapshotId: string,
): string {
  return `${sandboxId}:${snapshotId}`
}

export function decodeSnapshotRef(ref: string): {
  sandboxId: string
  snapshotId: string
} {
  const split = ref.indexOf(':')
  if (split <= 0 || split === ref.length - 1) {
    throw new Error(
      `tangle: snapshot id must be "<sandboxId>:<snapshotId>" (got ${JSON.stringify(ref)})`,
    )
  }
  return {
    sandboxId: ref.slice(0, split),
    snapshotId: ref.slice(split + 1),
  }
}

export interface TangleHandleDeps {
  sandbox: SandboxInstance
  workdir: string
}

export class TangleHandle implements SandboxHandle {
  readonly id: string
  readonly provider = 'tangle'
  readonly workspaceRoot: string
  readonly capabilities = TANGLE_CAPS
  readonly fs: SandboxHandle['fs']
  readonly git: SandboxHandle['git']
  readonly process: SandboxHandle['process']
  readonly ports: SandboxHandle['ports']
  readonly env: SandboxHandle['env']

  private readonly sandbox: SandboxInstance
  private readonly workdir: string
  private readonly envVars: Record<string, string> = {}

  constructor(deps: TangleHandleDeps) {
    this.sandbox = deps.sandbox
    this.workdir = deps.workdir
    this.workspaceRoot = deps.workdir
    this.id = deps.sandbox.id

    this.process = {
      exec: (command, opts) => this.exec(command, opts),
      spawn: (command, opts) => this.spawnProcess(command, opts),
    }

    this.fs = {
      read: async (path, options) => {
        throwIfAborted(options)
        return this.sandbox.read(this.abs(path))
      },
      readBytes: (path, options) => this.readBytes(path, options),
      write: async (path, data, options) => {
        throwIfAborted(options)
        const abs = this.abs(path)
        if (typeof data === 'string') {
          await this.sandbox.write(abs, data)
          return
        }
        await this.sandbox.fs.uploadData(abs, data)
      },
      list: async (path, options) => {
        throwIfAborted(options)
        const entries = await this.sandbox.fs.list(this.abs(path), {
          all: true,
        })
        const base = path.replace(/\/$/, '')
        return entries.map((entry: FileInfo) => ({
          name: entry.name,
          path: `${base}/${entry.name}`,
          type: entry.isDir ? ('dir' as const) : ('file' as const),
        }))
      },
      lstat: async (path, options) => {
        throwIfAborted(options)
        return this.lstat(this.abs(path), options?.signal)
      },
      mkdir: async (path, options) => {
        throwIfAborted(options)
        await this.sandbox.fs.mkdir(this.abs(path), { recursive: true })
      },
      remove: async (path, options) => {
        throwIfAborted(options)
        await this.sandbox.fs.delete(this.abs(path), { recursive: true })
      },
      rename: async (from, to, options) => {
        throwIfAborted(options)
        await this.sandbox.fs.rename(this.abs(from), this.abs(to))
      },
      exists: async (path, options) => {
        throwIfAborted(options)
        return this.sandbox.fs.exists(this.abs(path))
      },
    }

    this.git = createExecBackedGit(this.process, this.workspaceRoot)

    this.ports = {
      connect: async (port, options) => {
        options?.signal?.throwIfAborted()
        return this.connectPort(port)
      },
    }

    this.env = {
      set: async (vars) => {
        Object.assign(this.envVars, vars)
        await this.sandbox.setRuntimeEnv(vars)
      },
    }
  }

  private abs(path: string): string {
    if (this.workdir === '/workspace') return path
    if (path === '/workspace') return this.workdir
    if (path.startsWith('/workspace/')) {
      return `${this.workdir}/${path.slice('/workspace/'.length)}`
    }
    return path
  }

  private mergedEnv(extra?: Record<string, string>): Record<string, string> {
    return { ...this.envVars, ...extra }
  }

  private async readBytes(
    path: string,
    options?: SandboxFsOptions,
  ): Promise<Uint8Array> {
    throwIfAborted(options)
    const dir = await mkdtemp(join(tmpdir(), 'tanstack-tangle-'))
    const local = join(dir, 'blob')
    try {
      await this.sandbox.fs.download(this.abs(path), local, {
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      })
      return await readFile(local)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  private async lstat(
    path: string,
    signal: AbortSignal | undefined,
  ): Promise<SandboxFsStat | undefined> {
    const result = await this.exec(lstatCommand(path), {
      ...(signal !== undefined ? { signal } : {}),
    })
    if (result.exitCode === 0 && result.stdout.trim() === LSTAT_MISSING) {
      return undefined
    }
    if (result.exitCode !== 0) {
      throw new Error(
        `lstat failed: ${`${result.stdout}\n${result.stderr}`.trim()}`,
      )
    }
    return parseLstatOutput(result.stdout)
  }

  private async exec(
    command: string,
    opts?: ProcessOptions,
  ): Promise<ExecResult> {
    opts?.signal?.throwIfAborted()
    const env = this.mergedEnv(opts?.env)
    const result: TangleExecResult = await this.sandbox.exec(command, {
      cwd: opts?.cwd ? this.abs(opts.cwd) : this.workdir,
      timeoutMs: MAX_EXEC_TIMEOUT_MS,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
    })
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
    }
  }

  private async spawnProcess(
    command: string,
    opts?: ProcessOptions,
  ): Promise<SpawnHandle> {
    opts?.signal?.throwIfAborted()
    const env = this.mergedEnv(opts?.env)
    const proc: Process = await this.sandbox.process.spawn(command, {
      cwd: opts?.cwd ? this.abs(opts.cwd) : this.workdir,
      timeoutMs: 0,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    })

    const onAbort = (): void => {
      void proc.kill('SIGKILL', { tree: true })
    }
    opts?.signal?.addEventListener('abort', onAbort, { once: true })
    if (opts?.signal?.aborted === true) onAbort()

    const exit = proc.wait().finally(() => {
      opts?.signal?.removeEventListener('abort', onAbort)
    })

    return {
      pid: proc.pid,
      stdout: proc.stdout(),
      stderr: proc.stderr(),
      stdin: {
        write: async () => {
          throw new UnsupportedCapabilityError('tangle', 'writableStdin')
        },
        end: async () => {
          throw new UnsupportedCapabilityError('tangle', 'writableStdin')
        },
      },
      wait: () => exit,
      kill: async () => {
        await proc.kill('SIGKILL', { tree: true })
      },
    }
  }

  private async connectPort(port: number): Promise<SandboxChannel> {
    const link = await this.sandbox.previewLinks.create(port)
    return { url: link.url }
  }

  snapshot = async (
    label?: string,
    options?: { signal?: AbortSignal },
  ): Promise<SnapshotRef> => {
    options?.signal?.throwIfAborted()
    const snap = await this.sandbox.snapshot(
      label !== undefined ? { tags: [label] } : {},
    )
    return {
      id: encodeSnapshotRef(this.id, snap.snapshotId),
      ...(label !== undefined ? { label } : {}),
    }
  }

  fork = async (options?: { signal?: AbortSignal }): Promise<SandboxHandle> => {
    options?.signal?.throwIfAborted()
    const forked = await this.sandbox.fork(1)
    const child = forked.children[0]
    if (!forked.complete || child === undefined) {
      throw new Error('tangle: fork did not return a child sandbox')
    }
    const handle = new TangleHandle({
      sandbox: child,
      workdir: this.workdir,
    })
    await handle.env.set(this.envVars)
    return handle
  }

  async destroy(): Promise<void> {
    await this.sandbox.delete()
  }
}

function throwIfAborted(options?: SandboxFsOptions): void {
  options?.signal?.throwIfAborted()
}
