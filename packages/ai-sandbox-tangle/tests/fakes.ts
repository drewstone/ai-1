import { vi } from 'vitest'
import type { SandboxInstance } from '@tangle-network/sandbox'
import type { TangleClient } from '../src/provider'

export function sandboxStub(
  id = 'sbx_123',
  status: SandboxInstance['status'] = 'running',
): SandboxInstance {
  const fs = {
    mkdir: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    delete: vi.fn(async () => undefined),
    rename: vi.fn(async () => ({})),
    exists: vi.fn(async () => true),
    uploadData: vi.fn(async () => ({})),
    download: vi.fn(async () => ({ sizeBytes: 0, sha256: '' })),
  }
  return {
    id,
    status,
    fs,
    read: vi.fn(async () => ''),
    write: vi.fn(async () => ({})),
    exec: vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
    process: {
      spawn: vi.fn(async () => ({
        pid: 42,
        stdout: async function* () {},
        stderr: async function* () {},
        wait: async () => 0,
        kill: vi.fn(async () => undefined),
      })),
    },
    previewLinks: {
      create: vi.fn(async (port: number) => ({
        url: `https://preview.example/${port}`,
      })),
    },
    setRuntimeEnv: vi.fn(async () => undefined),
    snapshot: vi.fn(async () => ({
      snapshotId: 'snap_1',
      createdAt: new Date(),
      tags: [],
    })),
    deleteSnapshot: vi.fn(async () => ({
      snapshotId: 'snap_1',
      outcome: 'deleted',
    })),
    fork: vi.fn(async () => ({
      children: [sandboxStub('sbx_fork')],
      requestedCount: 1,
      materializedCount: 1,
      complete: true,
    })),
    waitFor: vi.fn(async () => undefined),
    resume: vi.fn(async () => undefined),
    delete: vi.fn(async () => ({ sandboxId: id, outcome: 'destroyed' })),
  } as unknown as SandboxInstance
}

export function fakeClient(sandbox = sandboxStub()): {
  client: TangleClient
  sandbox: SandboxInstance
  create: ReturnType<typeof vi.fn>
  get: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
  fetch: ReturnType<typeof vi.fn>
} {
  const create = vi.fn(async () => sandbox)
  const get = vi.fn(async () => sandbox)
  const del = vi.fn(async () => ({ outcome: 'destroyed' }))
  const fetch = vi.fn(async () => new Response(null, { status: 204 }))
  return {
    sandbox,
    create,
    get,
    delete: del,
    fetch,
    client: {
      create,
      get,
      delete: del,
      fetch,
    },
  }
}
