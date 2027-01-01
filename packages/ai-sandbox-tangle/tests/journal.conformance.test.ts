/**
 * Journal conformance for the Tangle provider.
 *
 * `killableProcesses` is false until a live kill is measured, so the follow
 * cases stay on the poll path. Without `TANGLE_API_KEY` the suite is a named
 * skip.
 */
import { runJournalConformance } from '@tanstack/ai-sandbox/testkit'
import { tangleSandbox } from '../src/index'

const apiKey = process.env.TANGLE_API_KEY

runJournalConformance({
  name: 'tangle',
  createHandle: async () => {
    const provider = tangleSandbox(apiKey !== undefined ? { apiKey } : {})
    const handle = await provider.create({})
    return { handle, dispose: () => handle.destroy() }
  },
  followUnsupported: {
    reason:
      'killableProcesses is false until a live Tangle sandbox shows that kill stops a background child',
  },
  ...(apiKey
    ? {}
    : { unsupported: { reason: 'no TANGLE_API_KEY in the environment' } }),
})
