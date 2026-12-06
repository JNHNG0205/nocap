import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

function anvilBin(): string {
  const home = join(homedir(), '.foundry', 'bin', 'anvil')
  return existsSync(home) ? home : 'anvil'
}

async function rpcUp(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    })
    return r.ok
  } catch {
    return false
  }
}

export async function startAnvil(args: string[] = []): Promise<{ url: string; stop(): Promise<void> }> {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const proc = spawn(anvilBin(), ['--port', String(port), '--silent', ...args], { stdio: 'ignore' })
  let exited = false
  proc.once('exit', () => { exited = true })
  proc.once('error', () => { exited = true })
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error('anvil exited before becoming ready')
    if (await rpcUp(url)) {
      return {
        url,
        stop: () =>
          new Promise<void>((resolve) => {
            if (exited) return resolve()
            proc.once('exit', () => resolve())
            proc.kill()
          }),
      }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  proc.kill()
  throw new Error('anvil did not start in time')
}
