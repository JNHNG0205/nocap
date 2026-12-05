// Builds the text of src/escrow/abi.ts from contracts/out. Shared by gen-escrow-abi.ts and the staleness test.
import { readFileSync } from 'node:fs'

const OUT = new URL('../../../contracts/out/', import.meta.url)

export function readArtifactAbi(name: string): unknown[] {
  return JSON.parse(readFileSync(new URL(`${name}.sol/${name}.json`, OUT), 'utf8')).abi
}

export function escrowAbiSource(): string {
  const lit = (abi: unknown[]) => JSON.stringify(abi, null, 2)
  return `// GENERATED from contracts/out by scripts/gen-escrow-abi.ts. Do not edit by hand.
// Source: A's contracts/src/Escrow.sol and MockUSDC.sol (TRD 3.3, 3.4; differences from the TRD are
// listed in contracts/deployments/README.md and CLAUDE.md).

/** Escrow.State (TRD 3.1). None = 0 is an unknown jobId. */
export enum JobState {
  None = 0,
  Funded = 1,
  Submitted = 2,
  UnderEvaluation = 3,
  Completed = 4,
  Rejected = 5,
  Refunded = 6,
}

/** Escrow.RefundReason, JobRefunded.reason (uint8). */
export enum RefundReason {
  Expiry = 0,
  NoConfirmation = 1,
  EvaluationTimeout = 2,
}

export const escrowAbi = ${lit(readArtifactAbi('Escrow'))} as const

export const mockUsdcAbi = ${lit(readArtifactAbi('MockUSDC'))} as const
`
}
