import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runBaseline } from '../scripts/baseline';
import { gitSource } from '../scripts/git-source';
import { prepareRepair } from '../src/server/prepare';
import { scanRelease } from '../src/server/snapshot';

const expiresAt = '2026-12-17T12:00:00.000Z';
const cutoff = Date.parse(expiresAt);
const beforeExpiry = () => cutoff - 1;

test('replays real Git history with the app engine and a separate Git + jq comparator', async context => {
  const scratch = mkdtempSync(join(tmpdir(), 'monicker-replay-'));
  context.after(() => rmSync(scratch, { recursive: true, force: true }));
  const directory = join(scratch, 'billing');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Monicker Test', GIT_COMMITTER_NAME: 'Monicker Test',
    GIT_AUTHOR_EMAIL: 'fixtures@example.invalid', GIT_COMMITTER_EMAIL: 'fixtures@example.invalid' };
  const { policy, fix, parent } = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', resolve(import.meta.dirname, '../scripts/seed-fixture.ts'), directory, expiresAt],
    { env, encoding: 'utf-8' }));
  const source = gitSource(directory, 'main');
  const initial = await scanRelease(source, false, beforeExpiry);
  assert.equal(initial.header.policySha, policy);
  assert.equal(initial.header.fixSha, fix);
  assert.equal(initial.branches[0].sha, parent);
  assert.equal(initial.branches[0].sha, initial.branches[1].sha);
  assert.deepEqual(initial.branches.map(branch => branch.status), ['needs-repair', 'matches-contract', 'manual-review']);

  const prior = initial.branches[0].snapshot;
  assert.ok(prior);
  const preview = await prepareRepair(source, prior, beforeExpiry);
  assert.equal(preview.status, 'ready');
  const baseline = await runBaseline(directory, 'main', 'release/current', beforeExpiry);
  assert.equal(baseline.policySha, policy);
  assert.equal(baseline.fixSha, fix);
  assert.deepEqual(baseline.branches.map(branch => branch.status), initial.branches.map(branch => branch.status));
  assert.deepEqual(baseline.branches[0].review?.operations, preview.envelope.operations);
  assert.deepEqual(baseline.branches.slice(1).map(branch => branch.review), [undefined, undefined]);

  function git(...args: string[]) {
    return execFileSync('git', ['-C', directory, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
      { env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  git('switch', 'release/current');
  const config = join(directory, 'config', 'billing.json');
  const original = readFileSync(config, 'utf-8');
  const changed = original.replace('"scale": 0', '"scale": 2');
  assert.notEqual(changed, original);
  writeFileSync(config, changed);
  assert.equal((await scanRelease(source, false, beforeExpiry)).branches[0].status, 'needs-repair');
  git('commit', '-am', 'Apply the reviewed scale correction');
  const correctedSha = git('rev-parse', 'HEAD');
  assert.notEqual(correctedSha, parent);
  const cleared = await scanRelease(source, false, beforeExpiry);
  assert.equal(cleared.branches[0].sha, correctedSha);
  assert.equal(cleared.branches[0].status, 'matches-contract');
  assert.deepEqual(await prepareRepair(source, prior, beforeExpiry), { status: 'blocked', code: 'STALE_SNAPSHOT' });
  const expired = await scanRelease(source, false, () => cutoff);
  assert.equal(expired.branches[1].status, 'needs-repair');
  assert.equal((await runBaseline(directory, 'main', undefined, () => cutoff)).branches[1].status, 'needs-repair');

  writeFileSync(config, JSON.stringify({ refund: [{ scale: 2 }], archive: { refund: { scale: 2 } } }));
  git('commit', '-am', 'Retarget refund to an unsupported container');
  assert.equal((await scanRelease(source, false, beforeExpiry)).branches[0].status, 'manual-review');
  assert.equal((await runBaseline(directory, 'main', 'release/current', beforeExpiry)).branches[0].status, 'manual-review');
});
