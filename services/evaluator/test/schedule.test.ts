import { describe, expect, test } from 'vitest'
import type { Hex } from '@nocap/shared'
import { nextAction } from '../src/core/schedule.js'
import { UNDER_EVALUATION, type Availability } from '../src/types.js'
import { makeJob } from './fixture.js'

const MAIN = '0x00000000000000000000000000000000000000aa' as Hex
const BACKUP = '0x00000000000000000000000000000000000000bb' as Hex
const FOREIGN = '0x00000000000000000000000000000000000000cc' as Hex
const keys = { main: MAIN, backup: BACKUP }
const M = 60n

function view(o: { assigned?: Hex; availability?: Availability; hasValidReveal?: boolean; state?: number } = {}) {
  return {
    ...makeJob().job,
    assignedEvaluator: o.assigned ?? MAIN,
    evalDeadline: 1000n,
    finalDeadline: 2000n,
    state: o.state ?? UNDER_EVALUATION,
    availability: o.availability ?? ('ok' as Availability),
    hasValidReveal: o.hasValidReveal ?? true,
  }
}
const act = (now: bigint, o?: Parameters<typeof view>[0]) => nextAction(now, view(o), keys, M)

describe('nextAction (§8.3)', () => {
  test('window A, assigned main, reveal+ok → evaluate/main', () =>
    expect(act(100n)).toEqual({ kind: 'evaluate', signer: 'main' }))
  test('window A, assigned backup → evaluate/backup', () =>
    expect(act(100n, { assigned: BACKUP })).toEqual({ kind: 'evaluate', signer: 'backup' }))
  test('window A, foreign assigned → wait', () => expect(act(100n, { assigned: FOREIGN })).toEqual({ kind: 'wait' }))
  test('window B, main assigned → evaluate/backup', () =>
    expect(act(1001n)).toEqual({ kind: 'evaluate', signer: 'backup' }))
  test('window B, backup assigned → evaluate/main', () =>
    expect(act(1001n, { assigned: BACKUP })).toEqual({ kind: 'evaluate', signer: 'main' }))
  test('window B, foreign assigned → evaluate/main', () =>
    expect(act(1001n, { assigned: FOREIGN })).toEqual({ kind: 'evaluate', signer: 'main' }))
  test('case-insensitive address match', () =>
    expect(act(100n, { assigned: MAIN.toUpperCase().replace('0X', '0x') as Hex })).toEqual({ kind: 'evaluate', signer: 'main' }))
  test('gap between windows (evalDeadline-margin .. evalDeadline inclusive) → wait', () => {
    expect(act(940n)).toEqual({ kind: 'wait' })
    expect(act(999n)).toEqual({ kind: 'wait' })
  })
  test('boundary: exactly evalDeadline → wait (Escrow takeover needs block.timestamp > evalDeadline); +1 is Window B', () => {
    expect(act(1000n)).toEqual({ kind: 'wait' })
    expect(act(1000n, { availability: 'bad' })).toEqual({ kind: 'wait' })
    expect(act(1000n, { assigned: FOREIGN, hasValidReveal: false })).toEqual({ kind: 'wait' })
    expect(act(1001n)).toEqual({ kind: 'evaluate', signer: 'backup' })
  })
  test('last tick of window A, no reveal → reject NO_VALID_REVEAL/main; 920 → wait', () => {
    expect(act(930n, { hasValidReveal: false })).toEqual({ kind: 'reject', code: 'NO_VALID_REVEAL', signer: 'main' })
    expect(act(920n, { hasValidReveal: false })).toEqual({ kind: 'wait' })
  })
  test('last tick, reveal present, availability pending → reject UNAVAILABLE', () =>
    expect(act(930n, { availability: 'pending' })).toEqual({ kind: 'reject', code: 'UNAVAILABLE', signer: 'main' }))
  test('availability pending earlier → wait', () => expect(act(100n, { availability: 'pending' })).toEqual({ kind: 'wait' }))
  test('availability bad → reject UNAVAILABLE immediately, beats NO_VALID_REVEAL', () => {
    expect(act(100n, { availability: 'bad' })).toEqual({ kind: 'reject', code: 'UNAVAILABLE', signer: 'main' })
    expect(act(100n, { availability: 'bad', hasValidReveal: false })).toEqual({ kind: 'reject', code: 'UNAVAILABLE', signer: 'main' })
  })
  test('window B last tick (1930) no reveal → reject/backup; 1929 → wait', () => {
    expect(act(1930n, { hasValidReveal: false })).toEqual({ kind: 'reject', code: 'NO_VALID_REVEAL', signer: 'backup' })
    expect(act(1929n, { hasValidReveal: false })).toEqual({ kind: 'wait' })
  })
  test('window B, bad availability → reject UNAVAILABLE', () =>
    expect(act(1500n, { availability: 'bad' })).toEqual({ kind: 'reject', code: 'UNAVAILABLE', signer: 'backup' }))
  test('boundary: finalDeadline - margin (1940) and 1941 → done; 1939 still acts', () => {
    expect(act(1939n)).toEqual({ kind: 'evaluate', signer: 'backup' })
    expect(act(1940n)).toEqual({ kind: 'done' })
    expect(act(1941n)).toEqual({ kind: 'done' })
  })
  test('boundary: evalDeadline - margin (940) not window A; 939 is', () => {
    expect(act(939n)).toEqual({ kind: 'evaluate', signer: 'main' })
    expect(act(940n)).toEqual({ kind: 'wait' })
  })
  test('settled job → done', () => {
    expect(act(100n, { state: 4 })).toEqual({ kind: 'done' })
    expect(act(1500n, { state: 5, availability: 'bad' })).toEqual({ kind: 'done' })
  })
  test('Tachi margin 180', () => {
    expect(nextAction(819n, view(), keys, 180n).kind).toBe('evaluate')
    expect(nextAction(820n, view(), keys, 180n)).toEqual({ kind: 'wait' })
  })
})
