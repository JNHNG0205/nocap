import { DatabaseSync } from 'node:sqlite'
import type { Hex } from 'viem'
import { UNDER_EVALUATION, type Availability, type JobKey, type JobView, type Reveal } from './types.js'

export type StoredJob = JobView & { availability: Availability; verdictTx: Hex | null }

export interface Store {
  upsertJob(j: JobView): void
  getJob(k: JobKey): StoredJob | null
  setAvailability(k: JobKey, v: Availability): void
  /** Records a re-read on-chain state; every other field stays. */
  setState(k: JobKey, state: number): void
  /** Stores a valid reveal. Returns false if one is already stored for the job (first wins). */
  putReveal(k: JobKey, r: Reveal, receivedAt?: number): boolean
  /** null when none is stored or it was purged after the verdict. */
  getReveal(k: JobKey): Reveal | null
  /** Records the verdict tx and the state it left the job in (Completed/Rejected), and purges plaintext (deliverable, eph_priv, request). */
  markDecided(k: JobKey, tx: Hex, state: number): void
  /** Purges plaintext (deliverable, eph_priv, request) without a verdict tx: the job ended without our verdict. */
  purgeReveal(k: JobKey): void
  /** UnderEvaluation jobs on that chain with no verdict tx yet, ordered by escrow, jobId. */
  openJobs(chainId: bigint): StoredJob[]
  getCursor(chainId: bigint): bigint | null
  setCursor(chainId: bigint, n: bigint): void
  close(): void
}

// §8.7, verbatim.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS cursors (chain_id TEXT PRIMARY KEY, last_block TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  chain_id TEXT, escrow TEXT, job_id TEXT,
  buyer_enc_key TEXT, spec_hash TEXT, ciphertext_hash TEXT, delivery_cid TEXT, assigned_evaluator TEXT,
  eval_deadline INTEGER, final_deadline INTEGER, state INTEGER,
  availability TEXT NOT NULL DEFAULT 'pending' CHECK (availability IN ('pending','ok','bad')),
  verdict_tx TEXT, PRIMARY KEY (chain_id, escrow, job_id));
CREATE TABLE IF NOT EXISTS reveals (
  chain_id TEXT, escrow TEXT, job_id TEXT, request TEXT, agent_context TEXT, deliverable TEXT,
  eph_priv TEXT, nonce TEXT, received_at INTEGER, PRIMARY KEY (chain_id, escrow, job_id));
`

const key = (k: JobKey) => [k.chainId.toString(), k.escrow.toLowerCase(), k.jobId.toString()] as const

type JobRow = {
  chain_id: string; escrow: string; job_id: string; buyer_enc_key: string; spec_hash: string; ciphertext_hash: string
  delivery_cid: string; assigned_evaluator: string; eval_deadline: bigint; final_deadline: bigint; state: bigint
  availability: Availability; verdict_tx: string | null
}

const toJob = (r: JobRow): StoredJob => ({
  chainId: BigInt(r.chain_id),
  escrow: r.escrow as Hex,
  jobId: BigInt(r.job_id),
  buyerEncKey: r.buyer_enc_key as Hex,
  specHash: r.spec_hash as Hex,
  ciphertextHash: r.ciphertext_hash as Hex,
  deliveryCid: r.delivery_cid,
  assignedEvaluator: r.assigned_evaluator as Hex,
  evalDeadline: BigInt(r.eval_deadline),
  finalDeadline: BigInt(r.final_deadline),
  state: Number(r.state),
  availability: r.availability,
  verdictTx: r.verdict_tx as Hex | null,
})

export function openStore(path: string): Store {
  const db = new DatabaseSync(path)
  db.exec(SCHEMA)
  const q = (sql: string) => {
    const s = db.prepare(sql)
    s.setReadBigInts(true)
    return s
  }
  const upsert = q(`INSERT INTO jobs (chain_id, escrow, job_id, buyer_enc_key, spec_hash, ciphertext_hash, delivery_cid,
      assigned_evaluator, eval_deadline, final_deadline, state) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (chain_id, escrow, job_id) DO UPDATE SET buyer_enc_key=excluded.buyer_enc_key, spec_hash=excluded.spec_hash,
      ciphertext_hash=excluded.ciphertext_hash, delivery_cid=excluded.delivery_cid, assigned_evaluator=excluded.assigned_evaluator,
      eval_deadline=excluded.eval_deadline, final_deadline=excluded.final_deadline, state=excluded.state`)
  const getJob = q('SELECT * FROM jobs WHERE chain_id=? AND escrow=? AND job_id=?')
  const setAvail = q('UPDATE jobs SET availability=? WHERE chain_id=? AND escrow=? AND job_id=?')
  const setState = q('UPDATE jobs SET state=? WHERE chain_id=? AND escrow=? AND job_id=?')
  const putReveal = q(`INSERT OR IGNORE INTO reveals (chain_id, escrow, job_id, request, agent_context, deliverable, eph_priv, nonce,
      received_at) VALUES (?,?,?,?,?,?,?,?,?)`)
  const getReveal = q('SELECT request, agent_context, deliverable, eph_priv, nonce FROM reveals WHERE chain_id=? AND escrow=? AND job_id=?')
  const setVerdict = q('UPDATE jobs SET verdict_tx=?, state=? WHERE chain_id=? AND escrow=? AND job_id=?')
  const purge = q('UPDATE reveals SET deliverable=NULL, eph_priv=NULL, request=NULL WHERE chain_id=? AND escrow=? AND job_id=?')
  const open = q(`SELECT * FROM jobs WHERE chain_id=? AND state=? AND verdict_tx IS NULL ORDER BY escrow, CAST(job_id AS INTEGER)`)
  const getCur = q('SELECT last_block FROM cursors WHERE chain_id=?')
  const setCur = q('INSERT INTO cursors (chain_id, last_block) VALUES (?,?) ON CONFLICT (chain_id) DO UPDATE SET last_block=excluded.last_block')

  return {
    upsertJob(j) {
      upsert.run(...key(j), j.buyerEncKey, j.specHash, j.ciphertextHash, j.deliveryCid, j.assignedEvaluator,
        j.evalDeadline, j.finalDeadline, j.state)
    },
    getJob(k) {
      const r = getJob.get(...key(k)) as JobRow | undefined
      return r ? toJob(r) : null
    },
    setAvailability(k, v) {
      setAvail.run(v, ...key(k))
    },
    setState(k, state) {
      setState.run(state, ...key(k))
    },
    putReveal(k, r, receivedAt = Math.floor(Date.now() / 1000)) {
      const res = putReveal.run(...key(k), r.request, r.agentContext, r.deliverable, r.ephPriv, r.nonce, receivedAt)
      return Number(res.changes) === 1
    },
    getReveal(k) {
      const r = getReveal.get(...key(k)) as Record<string, string | null> | undefined
      if (!r || r.deliverable === null || r.request === null || r.eph_priv === null) return null
      return {
        request: r.request,
        agentContext: r.agent_context as string,
        deliverable: r.deliverable,
        ephPriv: r.eph_priv as Hex,
        nonce: r.nonce as Hex,
      }
    },
    markDecided(k, tx, state) {
      db.exec('BEGIN')
      try {
        setVerdict.run(tx, state, ...key(k))
        purge.run(...key(k))
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    purgeReveal(k) {
      purge.run(...key(k))
    },
    openJobs(chainId) {
      return (open.all(chainId.toString(), UNDER_EVALUATION) as JobRow[]).map(toJob)
    },
    getCursor(chainId) {
      const r = getCur.get(chainId.toString()) as { last_block: string } | undefined
      return r ? BigInt(r.last_block) : null
    },
    setCursor(chainId, n) {
      setCur.run(chainId.toString(), n.toString())
    },
    close() {
      db.close()
    },
  }
}
