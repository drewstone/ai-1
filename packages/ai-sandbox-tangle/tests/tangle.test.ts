import { describe, expect, it } from 'vitest'
import { tangleSandbox } from '../src/index'
import type { SandboxHandle } from '@tanstack/ai-sandbox'

const apiKey = process.env.TANGLE_API_KEY

describe.skipIf(!apiKey)('tangle provider (gated on TANGLE_API_KEY)', () => {
  it('creates a sandbox, runs exec, fs round-trip, and destroy', async () => {
    const provider = tangleSandbox({
      apiKey,
      maxSpendUsd: 0.1,
      maxLifetimeSeconds: 300,
    })
    let sandbox: SandboxHandle | undefined
    try {
      sandbox = await provider.create({ id: 'live-test' })
      await sandbox.fs.write('/workspace/hello.txt', 'hello from tangle')
      expect(await sandbox.fs.read('/workspace/hello.txt')).toBe(
        'hello from tangle',
      )
      const run = await sandbox.process.exec('pwd')
      expect(run.exitCode).toBe(0)
      expect(run.stdout).toContain('/home/agent')
    } finally {
      await sandbox?.destroy()
    }
  })
})
