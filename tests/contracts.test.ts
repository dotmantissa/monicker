import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindContract, evaluateCandidate } from '../src/domain/evaluate.ts';
import { equal, MAX_DEPTH, MAX_JSON_BYTES, parseJson, pointerTokens } from '../src/domain/json.ts';
import { readPolicy } from '../src/domain/policy.ts';

const raw = (text: string) => new TextEncoder().encode(text);
const parse = (text: string) => parseJson(raw(text));
const expiresAt = '2026-12-17T12:00:00.000Z';
const deadline = Date.parse(expiresAt);
const waiver = {
  branch: 'release/legacy', pointer: '/refund/scale', expectedValue: 0,
  owner: 'Billing', reason: 'Legacy client expects integer refunds', expiresAt,
};
const config = {
  schemaVersion: 1, fixCommit: 'a'.repeat(40), configPath: 'config/billing.json',
  branches: ['release/current', 'release/legacy', 'release/stable'], exceptions: [waiver],
};
const policy = (value: unknown = config) => readPolicy(raw(JSON.stringify(value)), 'main');
const parent = parse('{"refund":{"scale":0,"enabled":false},"archive":{"scale":2},"unchanged":[1]}');
const fix = parse('{"archive":{"scale":2},"unchanged":[1],"refund":{"enabled":true,"scale":2}}');

test('strict parsing accepts only unambiguous bounded JSON', () => {
  for (const [text, code] of [
    ['{"x":1,"\\u0078":2}', 'DUPLICATE_KEY'], ['{"__proto__":0}', 'UNSAFE_PATH'],
    ['9007199254740992', 'UNSAFE_NUMBER'], ['-0', 'UNSAFE_NUMBER'], ['1e0', 'UNSAFE_NUMBER'],
    ['1.0', 'UNSAFE_NUMBER'], ['00', 'UNSAFE_NUMBER'], ['[false,]', 'INVALID_JSON'],
    ['{"a":1,}', 'INVALID_JSON'], ['true false', 'INVALID_JSON'], ['"\\uDFFF"', 'INVALID_JSON'],
    ['\ufeff{}', 'INVALID_JSON'],
    ['['.repeat(MAX_DEPTH + 1) + ']'.repeat(MAX_DEPTH + 1), 'DEPTH_LIMIT'],
  ]) assert.throws(() => parse(text), { message: code }, text);
  assert.throws(() => parseJson(new Uint8Array(MAX_JSON_BYTES + 1)), { message: 'JSON_TOO_LARGE' });
  assert.throws(() => parseJson(Uint8Array.of(0xc3, 0x28)), { message: 'INVALID_UTF8' });
  assert.equal(parse('9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.equal(equal(parse('{"b":1,"a":["💡",null]}'), parse('{"a":["💡",null],"b":1}')), true);
});

test('marks the same candidate as missing a fix or legitimately different by branch', () => {
  const contract = bindContract(policy(), parent, fix);
  assert.deepEqual(contract.changes.map(change => change.pointer), ['/refund/enabled', '/refund/scale']);
  const observed = parse('{"refund":{"scale":0,"enabled":true},"unrelated":{"region":"EU"},"archive":{"scale":2}}');
  assert.equal(evaluateCandidate(contract, 'release/current', observed, deadline - 1).status, 'needs-repair');
  const legacy = evaluateCandidate(contract, 'release/legacy', observed, deadline - 1);
  assert.equal(legacy.status, 'matches-contract');
  assert.equal(legacy.fields[1].reason, 'ACTIVE_EXCEPTION');
  assert.equal(legacy.fields[1].exception?.owner, 'Billing');
  assert.equal(legacy.fields[1].expected, 0);
  assert.equal(evaluateCandidate(contract, 'release/legacy', observed, deadline).status, 'needs-repair');
  assert.equal(evaluateCandidate(contract, 'release/legacy', fix, deadline - 1).fields[1].reason, 'EXCEPTION_MISMATCH');
  assert.equal(evaluateCandidate(contract, 'release/legacy', fix, deadline).status, 'matches-contract');
});

test('same values elsewhere and wrong typed values never satisfy the expected pointer', () => {
  const contract = bindContract(policy(), parent, fix);
  const renamed = parse('{"archive":{"scale":2,"enabled":true},"refund":{"renamed":2,"enabled":true}}');
  assert.equal(evaluateCandidate(contract, 'release/current', renamed, deadline).fields[1].reason, 'POINTER_MISSING');
  const third = parse('{"refund":{"scale":"2","enabled":false}}');
  assert.equal(evaluateCandidate(contract, 'release/current', third, deadline).status, 'manual-review');
  const repeated = bindContract(policy({ ...config, exceptions: [] }), parse('{"a":0,"b":0}'), parse('{"a":2,"b":2}'));
  assert.equal(evaluateCandidate(repeated, 'release/current', parse('{"a":2,"b":0}'), deadline).status, 'needs-repair');
});

test('supports escaped object path tokens but refuses any incomplete reference delta', () => {
  const contract = bindContract(policy({ ...config, exceptions: [] }), parse('{"a/b":{"~":false}}'), parse('{"a/b":{"~":true}}'));
  assert.deepEqual(pointerTokens(contract.changes[0].pointer), ['a/b', '~']);
  assert.equal(contract.changes[0].pointer, '/a~1b/~0');
  for (const [before, after] of [
    ['{"a":1,"b":1}', '{"a":2}'], ['{"a":1}', '{"a":2,"b":1}'], ['{"a":1}', '{"b":1}'],
    ['{"a":1,"b":[0]}', '{"a":2,"b":[1]}'], ['{"a":1}', '{"a":"1"}'], ['{"a":1}', '{"a":{"nested":1}}'],
  ]) assert.throws(() => bindContract(policy(), parse(before), parse(after)), { message: 'UNSUPPORTED_DELTA' });
  assert.throws(() => bindContract(policy(), fix, fix), { message: 'EMPTY_DELTA' });
  const many = (value: number) => parse(JSON.stringify(Object.fromEntries(Array.from({ length: 21 }, (_, index) => [index, value]))));
  assert.throws(() => bindContract(policy(), many(0), many(1)), { message: 'DELTA_LIMIT' });
});

test('fails closed on malformed policy or unbound exceptions', () => {
  assert.throws(() => policy({ ...config, schemaVersion: 2 }), { message: 'UNSUPPORTED_VERSION' });
  for (const change of [
    { branches: ['main'] }, { branches: ['release/current', 'release/current'] }, { branches: [] },
    { configPath: '.monicker/policy.json' }, { configPath: '../billing.json' }, { configPath: 'config/%2Fbilling.json' },
    { configPath: '/config/billing.json' }, { fixCommit: 'main' }, { extra: true },
  ]) assert.throws(() => policy({ ...config, ...change }), { message: 'INVALID_POLICY' });
  for (const exception of [
    { ...waiver, branch: 'release/other' }, { ...waiver, expiresAt: '2026-02-30T12:00:00.000Z' },
    { ...waiver, expiresAt: '2026-12-17T12:00:00Z' }, { ...waiver, owner: ' ' },
  ]) assert.throws(() => policy({ ...config, exceptions: [exception] }), { message: 'INVALID_EXCEPTION' });
  assert.throws(() => policy({ ...config, exceptions: [waiver, waiver] }), { message: 'INVALID_EXCEPTION' });
  assert.throws(() => policy({ ...config, exceptions: [{ ...waiver, pointer: '/refund/~2' }] }), { message: 'UNSAFE_PATH' });
  for (const exception of [
    { ...waiver, pointer: '/archive/scale' }, { ...waiver, expectedValue: '0' }, { ...waiver, expectedValue: 2 },
  ]) assert.throws(() => bindContract(policy({ ...config, exceptions: [exception] }), parent, fix), { message: 'INVALID_EXCEPTION' });
});
