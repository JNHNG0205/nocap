import { expect, test } from 'vitest'
import { AgentContextError, parseAgentContext } from '../src/index.js'

test('parses valid context', () =>
  expect(parseAgentContext('{"capabilities":["w"],"outputSchema":{"type":"object"}}').capabilities).toEqual(['w']))

test.each([
  '{}',
  '{"capabilities":[],"outputSchema":{}}',
  '{"capabilities":["w"]}',
  'not json',
  '{"capabilities":[1],"outputSchema":{"type":"object"}}',
  '{"capabilities":["w"],"outputSchema":[]}',
  'null',
])('rejects %s', (r) => expect(() => parseAgentContext(r)).toThrow(AgentContextError))
