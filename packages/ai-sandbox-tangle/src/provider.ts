import { Sandbox, SandboxError } from '@tangle-network/sandbox'
import {
  DEFAULT_WORKDIR,
  TANGLE_CAPS,
  TangleHandle,
  decodeSnapshotRef,
} from './handle'
import type {
  CreateSandboxOptions,
  EgressPolicy,
  SandboxInstance,
  SandboxRuntime,
} from '@tangle-network/sandbox'
import type {
  SandboxCapabilities,
  SandboxCreateInput,
  SandboxDeleteSnapshotInput,
  SandboxDestroyInput,
  SandboxHandle,
  SandboxPolicy,
  SandboxProvider,
  SandboxRestoreInput,
  SandboxResumeInput,
} from '@tanstack/ai-sandbox'

export interface TangleSandboxConfig {
  /** Tangle API key. Falls back to `TANGLE_API_KEY` when omitted. */
  apiKey?: string
  /**
   * Sandbox API URL. Falls back to `TANGLE_BASE_URL`, then
   * `SANDBOX_BASE_URL`, then `https://sandbox.tangle.tools`.
   */
  baseUrl?: string
  /** Pre-built SDK client. Tests pass a fake here. */
  client?: TangleClient
  /** Working directory. `/workspace` maps here. Defaults to `/home/agent`. */
  workdir?: string
  /** `docker` or `firecracker`. Omit to use the platform default. */
  runtime?: SandboxRuntime
  /** Catalog environment, template, or image reference. */
  environment?: string
  resources?: {
    cpuCores?: number
    memoryMB?: number
    diskGB?: number
  }
  maxSpendUsd?: number
  maxLifetimeSeconds?: number
  idleTimeoutSeconds?: number
  /** Extra metadata on every created sandbox. */
  metadata?: Record<string, string>
  /**
   * Egress used when the TanStack policy does not deny the network.
   * `policy.capabilities.network: 'deny'` always sends `{ mode: 'blocked' }`.
   */
  egressPolicy?: EgressPolicy
}

/** Metadata key for the deterministic id `ensure()` passes to `create`. */
export const INSTANCE_KEY_METADATA = 'tanstack-ai-key'

const ENDED = new Set(['failed', 'expired', 'deleted'])

/** Subset of the Tangle client this provider calls. */
export interface TangleClient {
  create: (
    options?: CreateSandboxOptions,
    requestOptions?: { signal?: AbortSignal },
  ) => Promise<SandboxInstance>
  get: (
    id: string,
    options?: { signal?: AbortSignal },
  ) => Promise<SandboxInstance | null>
  delete: (id: string, options?: { signal?: AbortSignal }) => Promise<unknown>
  fetch: (path: string, options?: RequestInit) => Promise<Response>
}

function assertHttps(baseUrl: string): void {
  const url = new URL(baseUrl)
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !loopback) {
    throw new Error(
      `tangle: baseUrl must use https (got ${url.protocol}//${url.host}); the API key travels in a request header.`,
    )
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof SandboxError && error.catalogCode === 'NOT_FOUND'
}

function egressPolicy(
  config: TangleSandboxConfig,
  policy: SandboxPolicy | undefined,
): EgressPolicy | undefined {
  if (policy?.capabilities?.network === 'deny') return { mode: 'blocked' }
  return config.egressPolicy
}

class TangleProvider implements SandboxProvider {
  readonly name = 'tangle'
  private readonly client: TangleClient

  constructor(private readonly config: TangleSandboxConfig) {
    if (config.baseUrl !== undefined) assertHttps(config.baseUrl)
    if (
      config.client !== undefined &&
      (config.apiKey !== undefined || config.baseUrl !== undefined)
    ) {
      throw new Error(
        'tangle: set apiKey and baseUrl on your client, not alongside it',
      )
    }
    this.client =
      config.client ??
      new Sandbox({
        ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
        ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
      })
  }

  capabilities(): SandboxCapabilities {
    return TANGLE_CAPS
  }

  private get workdir(): string {
    return this.config.workdir ?? DEFAULT_WORKDIR
  }

  private handle(sandbox: SandboxInstance): SandboxHandle {
    return new TangleHandle({ sandbox, workdir: this.workdir })
  }

  private createOptions(input: {
    id?: string
    env?: Record<string, string>
    policy?: SandboxPolicy
    fromSnapshot?: string
    fromSandboxId?: string
  }): CreateSandboxOptions {
    const metadata: Record<string, string> = { ...this.config.metadata }
    if (input.id !== undefined) metadata[INSTANCE_KEY_METADATA] = input.id
    const egress = egressPolicy(this.config, input.policy)
    return {
      agent: false,
      metadata,
      ...(this.config.runtime !== undefined
        ? { runtime: this.config.runtime }
        : {}),
      ...(this.config.environment !== undefined
        ? { environment: this.config.environment }
        : {}),
      ...(this.config.resources !== undefined
        ? { resources: this.config.resources }
        : {}),
      ...(this.config.maxSpendUsd !== undefined
        ? { maxSpendUsd: this.config.maxSpendUsd }
        : {}),
      ...(this.config.maxLifetimeSeconds !== undefined
        ? { maxLifetimeSeconds: this.config.maxLifetimeSeconds }
        : {}),
      ...(this.config.idleTimeoutSeconds !== undefined
        ? { idleTimeoutSeconds: this.config.idleTimeoutSeconds }
        : {}),
      ...(input.env !== undefined && Object.keys(input.env).length > 0
        ? { env: input.env }
        : {}),
      ...(egress !== undefined ? { egressPolicy: egress } : {}),
      ...(input.fromSnapshot !== undefined
        ? { fromSnapshot: input.fromSnapshot }
        : {}),
      ...(input.fromSandboxId !== undefined
        ? { fromSandboxId: input.fromSandboxId }
        : {}),
    }
  }

  private async boot(
    options: CreateSandboxOptions,
    signal: AbortSignal | undefined,
  ): Promise<SandboxHandle> {
    signal?.throwIfAborted()
    const sandbox = await this.client.create(
      options,
      signal !== undefined ? { signal } : undefined,
    )
    try {
      await sandbox.fs.mkdir(this.workdir, { recursive: true })
      signal?.throwIfAborted()
      return this.handle(sandbox)
    } catch (error) {
      await sandbox.delete().catch(() => undefined)
      throw error
    }
  }

  create(input: SandboxCreateInput): Promise<SandboxHandle> {
    return this.boot(
      this.createOptions({
        ...(input.id !== undefined ? { id: input.id } : {}),
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.policy !== undefined ? { policy: input.policy } : {}),
      }),
      input.signal,
    )
  }

  restoreSnapshot(input: SandboxRestoreInput): Promise<SandboxHandle> {
    const ref = decodeSnapshotRef(input.snapshotId)
    return this.boot(
      this.createOptions({
        fromSnapshot: ref.snapshotId,
        fromSandboxId: ref.sandboxId,
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.policy !== undefined ? { policy: input.policy } : {}),
      }),
      input.signal,
    )
  }

  async resume(input: SandboxResumeInput): Promise<SandboxHandle | null> {
    input.signal?.throwIfAborted()
    let sandbox: SandboxInstance | null
    try {
      sandbox = await this.client.get(
        input.id,
        input.signal !== undefined ? { signal: input.signal } : undefined,
      )
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
    if (sandbox === null) return null
    if (ENDED.has(sandbox.status)) return null
    if (sandbox.status === 'pending' || sandbox.status === 'provisioning') {
      await sandbox.waitFor('running', {
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      })
    } else if (sandbox.status === 'stopped') {
      await sandbox.resume({
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      })
    }
    return this.handle(sandbox)
  }

  async destroy(input: SandboxDestroyInput): Promise<void> {
    input.signal?.throwIfAborted()
    try {
      await this.client.delete(
        input.id,
        input.signal !== undefined ? { signal: input.signal } : undefined,
      )
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
  }

  /**
   * Snapshots outlive the source sandbox for about 30 days. Delete uses the
   * source sandbox when it still exists, and the documented REST route when
   * `get` returns null.
   */
  async deleteSnapshot(input: SandboxDeleteSnapshotInput): Promise<void> {
    input.signal?.throwIfAborted()
    const ref = decodeSnapshotRef(input.snapshotId)
    const sandbox = await this.client.get(ref.sandboxId)
    if (sandbox !== null) {
      const result = await sandbox.deleteSnapshot(ref.snapshotId, {
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      })
      if (result.outcome === 'unknown') {
        throw new Error(
          `tangle: snapshot delete outcome unknown for ${input.snapshotId}`,
        )
      }
      return
    }
    const response = await this.client.fetch(
      `/v1/sandboxes/${encodeURIComponent(ref.sandboxId)}/snapshots/${encodeURIComponent(ref.snapshotId)}`,
      {
        method: 'DELETE',
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      },
    )
    if (response.status === 404 || response.ok) return
    throw new Error(
      `tangle: delete snapshot failed with HTTP ${response.status}`,
    )
  }
}

/**
 * Tangle sandbox provider. Runs harness adapters inside Tangle sandboxes
 * through the uniform `SandboxHandle`. Reads `TANGLE_API_KEY` when `apiKey`
 * is omitted.
 */
export function tangleSandbox(
  config: TangleSandboxConfig = {},
): SandboxProvider {
  return new TangleProvider(config)
}
