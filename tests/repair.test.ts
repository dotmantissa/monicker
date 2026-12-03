import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyGuarded } from '../src/domain/repair.ts';
import { POLICY_PATH } from '../src/domain/policy.ts';
import { prepareRepair } from '../src/server/prepare.ts';
import { scanRelease } from '../src/server/snapshot.ts';
import { SourceError, type RepositorySource } from '../src/server/source.ts';

const policySha = '1'.repeat(40);
const candidateSha = '2'.repeat(40);
const parentSha = '3'.repeat(40);
const fixSha = '4'.repeat(40);
const changedSha = '5'.repeat(40);
const configPath = 'config/billing.json';
const branch = 'release/legacy';
const expiresAt = '2026-12-17T12:00:00.000Z';
const deadline = Date.parse(expiresAt);
const before = deadline - 1;
const config = { refund: { scale: 0, mode: 'old', verified: true }, elsewhere: [1, { currency: 'USD' }] };

function fixture() {
  const state = {
    defaultBranch: 'main', policySha, candidateSha,
    beforeHead: (_branch: string) => {},
    beforeRepo: () => {},
    candidate: config,
  };
  const commits: Record<string, unknown> = {
    [`${policySha}:${POLICY_PATH}`]: {
      schemaVersion: 1, fixCommit: fixSha, configPath, branches: [branch], exceptions: [
        { branch, pointer: '/refund/scale', expectedValue: 0, owner: 'Billing', reason: 'Legacy refund scale', expiresAt },
      ],
    },
    [`${parentSha}:${configPath}`]: { ...config, refund: { ...config.refund, verified: false } },
    [`${fixSha}:${configPath}`]: { ...config, refund: { scale: 2, mode: 'new', verified: true } },
    [`${changedSha}:${configPath}`]: { ...config, refund: { ...config.refund, mode: 'new' } },
  };
  const source: RepositorySource = {
    async repository() { state.beforeRepo(); return { id: 'test', name: 'test/repo', url: 'https://bitbucket.org/test/repo', defaultBranch: state.defaultBranch }; },
    async head(name) { state.beforeHead(name); return name === branch ? state.candidateSha : state.policySha; },
    async parent(sha) { assert.equal(sha, fixSha); return parentSha; },
    async file(sha, path) {
      const data = sha === candidateSha && path === configPath ? state.candidate : commits[`${sha}:${path}`];
      if (data === undefined) throw new SourceError('NOT_FOUND');
      return new TextEncoder().encode(JSON.stringify(data));
    },
  };
  return { source, state };
}

async function scan(source: RepositorySource) {
  const result = await scanRelease(source, false, () => before);
  assert.equal(result.branches[0].status, 'needs-repair');
  const prior = result.branches[0].snapshot;
  assert.ok(prior);
  return prior;
}

test('preview tests every checked pointer before replacing only the old values', async () => {
  const { source, state } = fixture();
  const prior = await scan(source);
  const preview = await prepareRepair(source, prior, () => before);
  assert.equal(preview.status, 'ready');
  assert.equal(preview.envelope.purpose, 'review-only');
  assert.equal(preview.envelope.candidateSha, candidateSha);
  assert.equal(preview.envelope.nextExceptionExpiry, expiresAt);
  assert.deepEqual(preview.envelope.operations, [
    { op: 'test', path: '/refund/mode', value: 'old' }, { op: 'test', path: '/refund/scale', value: 0 },
    { op: 'test', path: '/refund/verified', value: true }, { op: 'replace', path: '/refund/mode', value: 'new' },
  ]);
  assert.deepEqual(applyGuarded(config, preview.envelope.operations), { ...config, refund: { ...config.refund, mode: 'new' } });
  assert.throws(() => applyGuarded({ ...config, refund: { ...config.refund, scale: 2 } }, preview.envelope.operations), /GUARD_FAILED/);
  assert.throws(() => applyGuarded({ ...config, refund: { mode: 'old', scale: 0 } }, preview.envelope.operations), /GUARD_FAILED/);
  assert.equal((await scanRelease(source, false, () => before)).branches[0].status, 'needs-repair');
  state.candidateSha = changedSha;
  const rescanned = await scanRelease(source, false, () => before);
  assert.equal(rescanned.branches[0].status, 'matches-contract');
  assert.equal(rescanned.branches[0].sha, changedSha);
});

test('a changed target, policy, default ref or expired decision never returns operations', async () => {
  const stale = { status: 'blocked', code: 'STALE_SNAPSHOT' };
  for (const move of ['branch', 'policy', 'default', 'expiry', 'target-during', 'policy-during', 'default-during', 'expiry-during']) {
    const { source, state } = fixture();
    const prior = await scan(source);
    let checked = 0;
    let repoReads = 0;
    const heads = new Map<string, number>();
    state.beforeRepo = () => {
      if (++repoReads === 2 && move === 'default-during') state.defaultBranch = 'trunk';
    };
    state.beforeHead = name => {
      const count = heads.get(name) ?? 0;
      heads.set(name, count + 1);
      if (count === 1 && name === branch && move === 'target-during') state.candidateSha = changedSha;
      if (count === 1 && name === 'main' && move === 'policy-during') state.policySha = changedSha;
    };
    if (move === 'branch') state.candidateSha = changedSha;
    if (move === 'policy') state.policySha = changedSha;
    if (move === 'default') state.defaultBranch = 'trunk';
    assert.deepEqual(await prepareRepair(source, prior, () => {
      checked++;
      return move === 'expiry' || (move === 'expiry-during' && checked === 2) ? deadline : before;
    }), stale, move);
  }
});

test('repair rejects untrusted extra inputs, newly denied access, and third values', async () => {
  const { source, state } = fixture();
  const prior = await scan(source);
  assert.deepEqual(await prepareRepair(source, { ...prior, operations: [] }, () => before), { status: 'blocked', code: 'INVALID_REQUEST' });
  let reads = 0;
  state.beforeRepo = () => { if (++reads === 2) throw new SourceError('ACCESS_DENIED'); };
  const denied = await prepareRepair(source, prior, () => before);
  assert.deepEqual(denied, { status: 'blocked', code: 'SOURCE_UNVERIFIED', problem: { code: 'ACCESS_DENIED', phase: 'repository' } });
  state.beforeRepo = () => {};
  state.candidate = { ...config, refund: { ...config.refund, mode: 'third' } };
  assert.deepEqual(await prepareRepair(source, prior, () => before), { status: 'blocked', code: 'NOT_REPAIRABLE' });
  const result = await scanRelease(source, false, () => before);
  assert.equal(result.branches[0].snapshot, undefined);
});
