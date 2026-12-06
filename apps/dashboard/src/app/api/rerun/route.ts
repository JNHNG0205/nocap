import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fetchStatement } from '@/lib/seller'

// Live re-run of a published statement (TRD 6.8). The browser sends only a CID. This route fetches that
// statement from IPFS, checks the bytes hash to the CID, then runs the auditor's own `rerun` command
// (services/auditor) and returns what it prints: MATCH or MISMATCH plus the signer. The auditor needs the repo,
// git, Node's sqlite and ETHERSCAN_API_KEY (services/auditor/.env), so this works on a machine that has them
// (local or self-hosted), not on a serverless host.
const AUDITOR_DIR = resolve(process.cwd(), '../../services/auditor')
const TIMEOUT_MS = 10 * 60_000

// The auditor's sqlite cache allows one writer, and a re-run is expensive: one at a time, others get 429.
let busy = false

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { cid?: unknown } | null
  const cid = typeof body?.cid === 'string' ? body.cid.trim() : ''
  if (!/^[a-z0-9]{20,120}$/i.test(cid)) return Response.json({ error: 'cid is required' }, { status: 400 })
  if (busy) return Response.json({ error: 'A re-run is already in progress. Try again when it finishes.' }, { status: 429 })
  busy = true
  let dir: string | null = null
  try {
    const f = await fetchStatement(`ipfs://${cid}`)
    if (f.status !== 'ok') return Response.json({ error: f.status === 'error' ? f.error : 'no statement' }, { status: 502 })
    if (f.cidMatches === false) return Response.json({ error: 'the gateway served bytes that do not match the CID; not re-running' }, { status: 502 })
    dir = await mkdtemp(join(tmpdir(), 'nocap-rerun-'))
    const file = join(dir, 'statement.json')
    await writeFile(file, JSON.stringify(f.statement))
    const r = await run(file)
    // Only MATCH or MISMATCH is a verdict. Anything else (missing key, RPC down) is a failure, not a mismatch.
    if (!/^(MATCH|MISMATCH)/m.test(r.output)) return Response.json({ error: 'the auditor did not finish', output: r.output }, { status: 500 })
    return Response.json({ match: /^MATCH /m.test(r.output), exitCode: r.code, output: r.output })
  } catch (e) {
    return Response.json({ error: (e as Error).message.split('\n')[0] }, { status: 500 })
  } finally {
    busy = false
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}

function run(file: string) {
  return new Promise<{ code: number | null; output: string }>((done, fail) => {
    const p = spawn(
      process.execPath,
      ['--experimental-sqlite', '--no-warnings=ExperimentalWarning', '--env-file-if-exists=.env', '--import', 'tsx', 'src/cli.ts', 'rerun', file],
      { cwd: AUDITOR_DIR },
    )
    let output = ''
    p.stdout.on('data', (d) => (output += d))
    p.stderr.on('data', (d) => (output += d))
    const timer = setTimeout(() => p.kill(), TIMEOUT_MS)
    p.on('error', fail)
    p.on('close', (code) => {
      clearTimeout(timer)
      done({ code, output: output.trim().slice(-4000) })
    })
  })
}
