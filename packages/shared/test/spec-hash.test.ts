import { expect, test } from 'vitest'
import { encodeAbiParameters, keccak256, toBytes } from 'viem'
import { specHash } from '../src/index.js'

test('matches abi.encode of the two keccaks', () =>
  expect(specHash('forecast Paris', '{"capabilities":["x"]}')).toBe(
    keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }],
        [keccak256(toBytes('forecast Paris')), keccak256(toBytes('{"capabilities":["x"]}'))],
      ),
    ),
  ))
