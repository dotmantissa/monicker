import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RequestProductMethod } from '@forge/api';
import { createBitbucketSource } from '../src/server/bitbucket.ts';
import { scanRelease } from '../src/server/snapshot.ts';

const workspace = '{11111111-1111-1111-1111-111111111111}';
const repo = '{22222222-2222-2222-2222-222222222222}';
const context = { workspaceId: workspace.slice(1, -1), extension: { repository: { uuid: repo } } };
const prefix = '/2.0/repositories/' + [workspace, repo].map(encodeURIComponent).join('/');
const policySha = 'a'.repeat(40);
const fixSha = 'b'.repeat(40);
const parentSha = 'c'.repeat(40);
const sharedCandidateSha = 'd'.repeat(40);
const stableSha = 'e'.repeat(40);
const configPath = 'config/billing.json';
const policy = { schemaVersion: 1, fixCommit: fixSha, configPath, branches: ['release/current', 'release/legacy', 'release/stable'],
  exceptions: [{ branch: 'release/legacy', pointer: '/refund/scale', expectedValue: 0, owner: 'Billing',
    reason: 'Integer refunds', expiresAt: '2026-12-17T12:00:00.000Z' }] };
const now = () => Date.parse('2026-12-17T11:59:59.999Z');
const refPath = (name: string) => `/refs/branches/${encodeURIComponent(name)}`;
const jsonMeta = (value: unknown) => new Response(JSON.stringify(value));

function file(sha: string, path: string, content: unknown) {
  const rawPath = `/src/${sha}/${path}`;
  const text = JSON.stringify(content);
  return {
    [rawPath]: () => new Response(text),
    [`${rawPath}?format=meta`]: () => jsonMeta({ type: 'commit_file', path, size: Buffer.byteLength(text), attributes: [], commit: { hash: sha } }),
  };
}

function adapter(overrides: Record<string, () => Response> = {}) {
  const fixture: Record<string, () => Response> = {
    '': () => jsonMeta({ uuid: repo, workspace: { uuid: workspace }, full_name: 'test-team/private-fixture', mainbranch: { name: 'main' } }),
    [refPath('main')]: () => jsonMeta({ name: 'main', target: { hash: policySha } }),
    [refPath('release/current')]: () => jsonMeta({ name: 'release/current', target: { hash: sharedCandidateSha } }),
    [refPath('release/legacy')]: () => jsonMeta({ name: 'release/legacy', target: { hash: sharedCandidateSha } }),
    [refPath('release/stable')]: () => jsonMeta({ name: 'release/stable', target: { hash: stableSha } }),
    [`/commit/${fixSha}`]: () => jsonMeta({ hash: fixSha, parents: [{ hash: parentSha }] }),
    ...file(policySha, '.monicker/policy.json', policy),
    ...file(parentSha, configPath, { refund: { scale: 0 }, archive: { scale: 2 } }),
    ...file(fixSha, configPath, { refund: { scale: 2 }, archive: { scale: 2 } }),
    ...file(sharedCandidateSha, configPath, { refund: { scale: 0 }, archive: { scale: 2 } }),
    ...file(sharedCandidateSha, '.monicker/policy.json', { ...policy, exceptions: [] }),
    [`/src/${stableSha}/${configPath}?format=meta`]: () => new Response(null, { status: 404 }),
    ...overrides,
  };
  const calls: string[] = [];
  let active = 0;
  let peak = 0;
  const request: RequestProductMethod = async (path, init) => {
    assert.equal(path.value.startsWith(prefix), true);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.ok(init?.signal);
    const relative = path.value.slice(prefix.length);
    calls.push(relative);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    assert.ok(fixture[relative], relative);
    return fixture[relative]();
  };
  return { calls, source: createBitbucketSource(context, request), peak: () => peak };
}

test('scanner pins authority and explicit slash-containing refs, deduplicates bytes, and redacts values by default', async () => {
  const run = adapter();
  const result = await scanRelease(run.source, false, now);
  assert.equal(result.problem, undefined);
  assert.deepEqual(result.branches.map(branch => branch.status), ['needs-repair', 'matches-contract', 'manual-review']);
  assert.deepEqual(result.branches[2].problem, { code: 'NOT_FOUND', phase: 'candidate-config' });
  assert.equal(result.branches[2].sha, stableSha);
  assert.equal(result.header.policySha, policySha);
  assert.equal(result.header.parentSha, parentSha);
  assert.equal(result.branches[0].fields[0].values, undefined);
  assert.equal(result.branches[1].fields[0].exception?.owner, 'Billing');
  assert.equal(run.calls.includes(`/src/${sharedCandidateSha}/.monicker/policy.json`), false);
  assert.equal(run.calls.includes(`/src/${sharedCandidateSha}/.monicker/policy.json?format=meta`), false);
  assert.equal(run.calls.filter(path => path === `/src/${sharedCandidateSha}/${configPath}`).length, 1);
  assert.equal(run.calls.length, 15);
  assert.equal(run.peak(), 3);
  const disclosed = await scanRelease(adapter().source, true, now);
  assert.deepEqual(disclosed.branches[0].fields[0].values, { before: 0, fix: 2, expected: 2, observed: 0 });
});

test('a missing policy, wrong fix binding, or merge fix never clears governed scope', async () => {
  for (const value of [
    { response: { hash: parentSha, parents: [{ hash: fixSha }] }, code: 'FIX_COMMIT_MISMATCH' },
    { response: { hash: fixSha, parents: [{ hash: parentSha }, { hash: stableSha }] }, code: 'FIX_NOT_SINGLE_PARENT' },
    { response: { hash: fixSha, parents: [] }, code: 'FIX_NOT_SINGLE_PARENT' },
  ]) {
    const run = adapter({ [`/commit/${fixSha}`]: () => jsonMeta(value.response) });
    const result = await scanRelease(run.source, false, now);
    assert.deepEqual(result.problem, { code: value.code, phase: 'fix' });
    assert.deepEqual(result.branches.map(branch => branch.status), Array(3).fill('manual-review'));
    assert.equal(run.calls.some(path => path.includes('release%2F')), false);
  }
  const denied = await scanRelease(adapter({ [`/src/${policySha}/.monicker/policy.json`]: () => new Response(null, { status: 403 }) }).source, false, now);
  assert.deepEqual(denied.problem, { code: 'ACCESS_DENIED', phase: 'policy' });
  assert.deepEqual(denied.branches, []);
});

test('directory JSON, redirects, and throttling do not supply candidate values', async () => {
  const rawPath = `/src/${sharedCandidateSha}/${configPath}`;
  for (const [route, response, code] of [
    [`${rawPath}?format=meta`, () => jsonMeta({ type: 'commit_directory' }), 'NOT_A_RAW_FILE'],
    [`${rawPath}?format=meta`, () => jsonMeta({ type: 'commit_file', path: configPath, attributes: ['link'], size: 6, commit: { hash: sharedCandidateSha } }), 'NOT_A_RAW_FILE'],
    [rawPath, () => new Response(null, { status: 301 }), 'UNEXPECTED_RESPONSE'],
    [rawPath, () => new Response(null, { status: 429 }), 'RETRY_LATER'],
  ] as const) {
    const run = adapter({ [route]: response });
    const result = await scanRelease(run.source, true, now);
    assert.equal(result.branches[0].status, 'manual-review');
    assert.equal(result.branches[0].problem?.code, code);
    assert.deepEqual(result.branches[0].fields, []);
    assert.ok(run.calls.length <= 15);
  }
});

test('verifies three distinct candidate files within 18 calls and rejects oversized blobs before fetching bytes', async () => {
  const legacySha = 'f'.repeat(40);
  const run = adapter({
    [refPath('release/legacy')]: () => jsonMeta({ name: 'release/legacy', target: { hash: legacySha } }),
    ...file(legacySha, configPath, { refund: { scale: 0 } }),
    ...file(stableSha, configPath, { refund: { scale: 2 } }),
  });
  assert.deepEqual((await scanRelease(run.source, false, now)).branches.map(branch => branch.status),
    ['needs-repair', 'matches-contract', 'matches-contract']);
  assert.equal(run.calls.length, 18);
  const over = adapter(file(sharedCandidateSha, configPath, { padding: 'a'.repeat(65_536) }));
  assert.equal((await scanRelease(over.source, false, now)).branches[0].problem?.code, 'JSON_TOO_LARGE');
  assert.equal(over.calls.includes(`/src/${sharedCandidateSha}/${configPath}`), false);
});

test('retries only one transient read per invocation', async () => {
  let attempts = 0;
  const run = adapter({
    [refPath('main')]: () => ++attempts === 1 ? new Response(null, { status: 503 }) : jsonMeta({ name: 'main', target: { hash: policySha } }),
    [refPath('release/stable')]: () => new Response(null, { status: 503 }),
  });
  const result = await scanRelease(run.source, false, now);
  assert.equal(result.branches[0].status, 'needs-repair');
  assert.equal(result.branches[2].problem?.code, 'UNEXPECTED_RESPONSE');
  assert.equal(run.calls.filter(path => path === refPath('main')).length, 2);
  assert.equal(run.calls.filter(path => path === refPath('release/stable')).length, 1);
});

test('invalid resolver context and exhausted request budgets fail without extra calls', async () => {
  const invalid = createBitbucketSource({ ...context, workspaceId: '../../other' }, async () => {
    assert.fail('invalid context cannot request Bitbucket');
  });
  const result = await scanRelease(invalid, false, now);
  assert.deepEqual(result.problem, { code: 'INVALID_CONTEXT', phase: 'repository' });
  const run = adapter();
  for (let index = 0; index < 18; index++) await run.source.head('main');
  await assert.rejects(run.source.head('main'), { message: 'REQUEST_LIMIT' });
  assert.equal(run.calls.length, 18);
});
