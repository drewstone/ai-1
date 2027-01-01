import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SandboxError } from '@tangle-network/sandbox'
import {
  INSTANCE_KEY_METADATA,
  decodeSnapshotRef,
  encodeSnapshotRef,
  tangleSandbox,
} from '../src/index'
import { fakeClient, sandboxStub } from './fakes'

describe('tangleSandbox create', () => {
  it('creates with agent disabled and stores the caller id in metadata', async () => {
    const fake = fakeClient()
    const handle = await tangleSandbox({ client: fake.client }).create({
      id: 'thread-1',
      env: { A: 'b' },
    })
    expect(handle.id).toBe('sbx_123')
    expect(handle.workspaceRoot).toBe('/home/agent')
    expect(fake.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: false,
        env: { A: 'b' },
        metadata: { [INSTANCE_KEY_METADATA]: 'thread-1' },
      }),
      undefined,
    )
    expect(fake.sandbox.fs.mkdir).toHaveBeenCalledWith('/home/agent', {
      recursive: true,
    })
  })

  it('maps a deny network policy onto egress mode blocked', async () => {
    const fake = fakeClient()
    await tangleSandbox({ client: fake.client }).create({
      policy: { capabilities: { network: 'deny' } },
    })
    expect(fake.create).toHaveBeenCalledWith(
      expect.objectContaining({ egressPolicy: { mode: 'blocked' } }),
      undefined,
    )
  })

  it('deletes the sandbox when workdir setup fails', async () => {
    const sandbox = sandboxStub()
    vi.mocked(sandbox.fs.mkdir).mockRejectedValue(new Error('disk full'))
    const fake = fakeClient(sandbox)
    await expect(
      tangleSandbox({ client: fake.client }).create({}),
    ).rejects.toThrow('disk full')
    expect(sandbox.delete).toHaveBeenCalledOnce()
  })

  it('rejects a plain-http baseUrl, but allows loopback', () => {
    expect(() =>
      tangleSandbox({ apiKey: 'k', baseUrl: 'http://sandbox.example' }),
    ).toThrow(/baseUrl must use https/)
    expect(() =>
      tangleSandbox({ apiKey: 'k', baseUrl: 'http://localhost:8787' }),
    ).not.toThrow()
  })
})

describe('tangleSandbox resume', () => {
  it('returns null when the sandbox is gone', async () => {
    const fake = fakeClient()
    fake.get.mockResolvedValue(null)
    expect(
      await tangleSandbox({ client: fake.client }).resume({ id: 'gone' }),
    ).toBeNull()
  })

  it('resumes a stopped sandbox', async () => {
    const sandbox = sandboxStub('sbx_stopped', 'stopped')
    const fake = fakeClient(sandbox)
    const handle = await tangleSandbox({ client: fake.client }).resume({
      id: 'sbx_stopped',
    })
    expect(handle?.id).toBe('sbx_stopped')
    expect(sandbox.resume).toHaveBeenCalledOnce()
  })

  it('rethrows errors that are not not-found', async () => {
    const fake = fakeClient()
    fake.get.mockRejectedValue(new Error('401'))
    await expect(
      tangleSandbox({ client: fake.client }).resume({ id: 'sbx_123' }),
    ).rejects.toThrow('401')
  })

  it('returns null for a not-found SDK error', async () => {
    const fake = fakeClient()
    fake.get.mockRejectedValue(
      new SandboxError('missing', { code: 'NOT_FOUND', status: 404 }),
    )
    expect(
      await tangleSandbox({ client: fake.client }).resume({ id: 'gone' }),
    ).toBeNull()
  })
})

describe('tangleSandbox restore and snapshots', () => {
  it('restores with both snapshot ids', async () => {
    const fake = fakeClient()
    await tangleSandbox({ client: fake.client }).restoreSnapshot!({
      snapshotId: encodeSnapshotRef('sbx_src', 'snap_1'),
      env: { SECRET: 's' },
    })
    expect(fake.create).toHaveBeenCalledWith(
      expect.objectContaining({
        fromSnapshot: 'snap_1',
        fromSandboxId: 'sbx_src',
        env: { SECRET: 's' },
      }),
      undefined,
    )
  })

  it('encodes and decodes snapshot refs', () => {
    expect(decodeSnapshotRef(encodeSnapshotRef('sbx', 'snap'))).toEqual({
      sandboxId: 'sbx',
      snapshotId: 'snap',
    })
  })

  it('deletes a snapshot through REST when the source sandbox is gone', async () => {
    const fake = fakeClient()
    fake.get.mockResolvedValue(null)
    await tangleSandbox({ client: fake.client }).deleteSnapshot!({
      snapshotId: 'sbx_src:snap_1',
    })
    expect(fake.fetch).toHaveBeenCalledWith(
      '/v1/sandboxes/sbx_src/snapshots/snap_1',
      expect.objectContaining({ method: 'DELETE' }),
    )
  })
})

describe('tangleSandbox destroy', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('treats a missing sandbox as success', async () => {
    const fake = fakeClient()
    fake.delete.mockRejectedValue(
      new SandboxError('missing', { code: 'NOT_FOUND', status: 404 }),
    )
    await expect(
      tangleSandbox({ client: fake.client }).destroy({ id: 'gone' }),
    ).resolves.toBeUndefined()
  })
})
