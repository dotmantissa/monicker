import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ContractError, parseJson } from '../src/domain/json.ts';
import { POLICY_PATH, readPolicy } from '../src/domain/policy.ts';
import type { Operation } from '../src/domain/repair.ts';
import type { ScanBranch } from '../src/scan.ts';
import { SourceError } from '../src/server/source.ts';
import { gitSource } from './git-source.ts';

type BaselineReport = { policySha: string; fixSha: string; configPath: string; checkedAt: string;
  branches: (Pick<ScanBranch, 'branch' | 'sha' | 'status'> & { review?: { purpose: 'review-only'; operations: Operation[] } })[] };

export async function runBaseline(directory: string, defaultBranch: string, reviewBranch?: string, clock = Date.now): Promise<BaselineReport> {
  if (execFileSync('jq', ['--version'], { encoding: 'utf-8' }).trim() !== 'jq-1.8.1') throw new Error('Baseline requires jq 1.8.1');
  const source = gitSource(directory, defaultBranch);
  await source.repository();
  const policySha = await source.head(defaultBranch);
  const policy = readPolicy(await source.file(policySha, POLICY_PATH), defaultBranch);
  const { fixCommit: fixSha, configPath: path, exceptions } = policy;
  const parentSha = await source.parent(fixSha);
  const parent = parseJson(await source.file(parentSha, path));
  const fix = parseJson(await source.file(fixSha, path));
  const candidates = await Promise.all(policy.branches.map(async branch => {
    let sha;
    try {
      sha = await source.head(branch);
      return { branch, sha, document: parseJson(await source.file(sha, path)) };
    } catch (error) {
      const code = error instanceof ContractError || error instanceof SourceError ? error.code : 'UNEXPECTED_RESPONSE';
      return { branch, sha, problem: { code, phase: sha ? 'candidate-config' : 'branch' } };
    }
  }));
  const now = clock();
  const input = { parent, fix, exceptions: exceptions.map(rule => ({ ...rule, expires: Date.parse(rule.expiresAt) })),
    candidates, reviewBranch, now, checkedAt: new Date(now).toISOString(), path, policySha, fixSha };
  const report: BaselineReport = JSON.parse(execFileSync('jq', ['-e', '-f', resolve(import.meta.dirname, 'compare.jq')],
    { input: JSON.stringify(input), encoding: 'utf-8', maxBuffer: 2 * 1024 * 1024, timeout: 5000 }));
  const draft = report.branches.find(branch => branch.review);
  if (draft) {
    const relevant = exceptions.filter(rule => rule.branch === draft.branch);
    if (policySha !== await source.head(defaultBranch) || draft.sha !== await source.head(draft.branch)
      || relevant.some(rule => now < Date.parse(rule.expiresAt) && clock() >= Date.parse(rule.expiresAt))) throw new Error('STALE_SNAPSHOT');
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory, defaultBranch, branch] = process.argv.slice(2);
  if (!directory || !defaultBranch || process.argv.length > 5) {
    console.error('Usage: npm run baseline -- <local-git-repo> <default-branch> [review-branch]');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await runBaseline(resolve(directory), defaultBranch, branch), null, 2));
    } catch (error) {
      const reason = error instanceof ContractError || error instanceof SourceError ? error.code
        : error instanceof Error && error.message === 'STALE_SNAPSHOT' ? error.message : 'BASELINE_UNVERIFIED';
      console.error('Manual review:', reason);
      process.exitCode = 2;
    }
  }
}
