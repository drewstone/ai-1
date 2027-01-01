import { describe, expect, it, vi } from 'vitest'
import { UnsupportedCapabilityError } from '@tanstack/ai-sandbox'
import { TangleHandle } from '../src/handle'
import { sandboxStub } from './fakes'

describe('TangleHandle', () => {
  it('maps /workspace onto the workdir for reads and writes', async () => {
    const sandbox = sandboxStub()
    const handle = new TangleHandle({ sandbox, workdir: '/home/agent' })
    await handle.fs.write('/workspace/hello.txt', 'hi')
    await handle.fs.read('/workspace/hello.txt')
    expect(sandbox.write).toHaveBeenCalledWith('/home/agent/hello.txt', 'hi')
    expect(sandbox.read).toHaveBeenCalledWith('/home/agent/hello.txt')
  })

  it('runs exec in the workdir with the one hour SDK limit', async () => {
    const sandbox = sandboxStub()
    vi.mocked(sandbox.exec).mockResolvedValue({
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
    })
    const handle = new TangleHandle({ sandbox, workdir: '/home/agent' })
    const result = await handle.process.exec('pwd', { env: { A: '1' } })
    expect(result.stdout).toBe('ok')
    expect(sandbox.exec).toHaveBeenCalledWith(
      'pwd',
      expect.objectContaining({
        cwd: '/home/agent',
        env: { A: '1' },
        timeoutMs: 60 * 60_000,
      }),
    )
  })

  it('rejects stdin writes because the SDK process has no writable stdin', async () => {
    const sandbox = sandboxStub()
    const handle = new TangleHandle({ sandbox, workdir: '/home/agent' })
    const proc = await handle.process.spawn('cat')
    await expect(proc.stdin.write('x')).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    )
  })

  it('returns a preview URL from previewLinks.create', async () => {
    const sandbox = sandboxStub()
    const handle = new TangleHandle({ sandbox, workdir: '/home/agent' })
    await expect(handle.ports.connect(3000)).resolves.toEqual({
      url: 'https://preview.example/3000',
    })
  })

  it('stores the source sandbox id on the snapshot ref', async () => {
    const sandbox = sandboxStub()
    const handle = new TangleHandle({ sandbox, workdir: '/home/agent' })
    await expect(handle.snapshot?.('ready')).resolves.toEqual({
      id: 'sbx_123:snap_1',
      label: 'ready',
    })
  })
})
