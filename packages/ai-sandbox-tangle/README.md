<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://tanstack.com/api/readme/ai.png?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://tanstack.com/api/readme/ai.png"
    />
    <img
      src="https://tanstack.com/api/readme/ai.png"
      alt="TanStack AI"
      width="900"
    />
  </picture>
</div>

<br />

# @tanstack/ai-sandbox-tangle

Tangle sandbox provider for [TanStack AI](https://tanstack.com/ai). Runs
harness adapters inside [Tangle](https://tangle.tools) cloud sandboxes through
the uniform `SandboxHandle`.

## Install

```bash
npm install @tanstack/ai @tanstack/ai-sandbox @tanstack/ai-sandbox-tangle
```

Set `TANGLE_API_KEY`.

## Usage

```ts
import {
  defineSandbox,
  defineWorkspace,
  withSandbox,
} from '@tanstack/ai-sandbox'
import { tangleSandbox } from '@tanstack/ai-sandbox-tangle'

const sandbox = defineSandbox({
  id: 'agent',
  provider: tangleSandbox({
    apiKey: process.env.TANGLE_API_KEY,
  }),
  workspace: defineWorkspace({ source: { type: 'none' } }),
})
```

Pass `withSandbox(sandbox)` as `chat()` middleware.

## Direct handle

```ts
import { tangleSandbox } from '@tanstack/ai-sandbox-tangle'

const provider = tangleSandbox()
const sbx = await provider.create({})
try {
  await sbx.fs.write('/workspace/hello.txt', 'hello from tangle')
  console.log(await sbx.fs.read('/workspace/hello.txt'))
  const run = await sbx.process.exec('node --version')
  console.log(run.stdout.trim(), run.exitCode)
} finally {
  await sbx.destroy()
}
```

## Capabilities

| Capability            | Supported | Notes                                                                  |
| --------------------- | --------- | ---------------------------------------------------------------------- |
| `fs`                  | yes       | Native Tangle file API. Binary reads use `fs.download`.                |
| `exec`                | yes       | `box.exec` with cwd, env, and signal.                                  |
| `env`                 | yes       | Create-time `env` plus `setRuntimeEnv`.                                |
| `ports`               | yes       | `previewLinks.create(port)` returns a public URL.                      |
| `snapshots`           | yes       | Snapshot refs store `sandboxId:snapshotId` because restore needs both. |
| `durableFilesystem`   | yes       | A stopped sandbox keeps its files.                                     |
| `backgroundProcesses` | yes       | `process.spawn` with stdout and stderr streams.                        |
| `writableStdin`       | no        | The process handle has no writable stdin.                              |
| `killableProcesses`   | no        | Not measured against a live sandbox.                                   |
| `networkPolicy`       | yes       | `network: 'deny'` maps to egress `blocked`.                            |
| `fork`                | yes       | Native `fork(1)`.                                                      |
