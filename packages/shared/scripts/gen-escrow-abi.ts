// Writes src/escrow/abi.ts from A's Foundry output (contracts/out is not committed).
// Run after `forge build` in contracts/ whenever Escrow.sol or MockUSDC.sol changes:
//   pnpm --filter @nocap/shared gen:abi
// test/escrow.test.ts fails if the committed file is out of date with contracts/out.
import { writeFileSync } from 'node:fs'
import { escrowAbiSource } from './escrow-abi-source.js'

writeFileSync(new URL('../src/escrow/abi.ts', import.meta.url), escrowAbiSource())
console.log('wrote packages/shared/src/escrow/abi.ts')
