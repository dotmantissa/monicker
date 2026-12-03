import { createHash } from 'node:crypto';
import { NeedsAuthenticationError } from '@forge/api';
import { bindContract, evaluateCandidate, type Contract, type Field } from '../domain/evaluate.ts';
import { ContractError, parseJson, type Json } from '../domain/json.ts';
import { POLICY_PATH, readPolicy } from '../domain/policy.ts';
import type { Phase, Problem, RepairRequest, Repository, ScanBranch, ScanField, ScanHeader, ScanResult } from '../scan.ts';
import { SourceError, type RepositorySource } from './source.ts';

export class SnapshotError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.code);
    this.problem = problem;
  }
}

export async function step<T>(phase: Phase, work: () => Promise<T> | T): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof NeedsAuthenticationError || error instanceof SnapshotError) throw error;
    throw new SnapshotError({ phase, code: error instanceof ContractError || error instanceof SourceError
      ? error.code : 'UNEXPECTED_RESPONSE' });
  }
}

export type Authority = {
  repository: Repository;
  policySha: string;
  parentSha: string;
  contract: Contract;
};

export function activeExpiries(authority: Authority, branch: string, now: number) {
  return authority.contract.policy.exceptions.filter(rule => rule.branch === branch && now < Date.parse(rule.expiresAt))
    .map(rule => rule.expiresAt).sort();
}

export function repairSnapshot(authority: Authority, branch: string, candidateSha: string, now: number): RepairRequest {
  const { repository, policySha, contract } = authority;
  const snapshotId = createHash('sha256').update(JSON.stringify([repository.id, repository.defaultBranch,
    policySha, contract.policy.fixCommit, branch, candidateSha, activeExpiries(authority, branch, now)])).digest('hex');
  return { branch, candidateSha, defaultBranch: repository.defaultBranch, policySha, snapshotId };
}

export function snapshots(source: RepositorySource) {
  const files = new Map<string, Promise<Uint8Array>>();
  function file(sha: string, path: string) {
    const key = `${sha}:${path}`;
    const prior = files.get(key);
    if (prior) return prior;
    const pending = source.file(sha, path);
    files.set(key, pending);
    return pending;
  }
  return {
    async authority(header: ScanHeader, governed: (branches: string[]) => void = () => undefined): Promise<Authority> {
      const repository = header.repository = await step('repository', () => source.repository());
      const policySha = header.policySha = await step('policy-ref', () => source.head(repository.defaultBranch));
      const policy = await step('policy', async () => readPolicy(await file(policySha, POLICY_PATH), repository.defaultBranch));
      header.configPath = policy.configPath;
      header.fixSha = policy.fixCommit;
      governed(policy.branches);
      const parentSha = header.parentSha = await step('fix', () => source.parent(policy.fixCommit));
      const [parent, fix] = await Promise.all([
        step('parent-config', async () => parseJson(await file(parentSha, policy.configPath))),
        step('fix-config', async () => parseJson(await file(policy.fixCommit, policy.configPath))),
      ]);
      const contract = await step('policy', () => bindContract(policy, parent, fix));
      return { repository, policySha, parentSha, contract };
    },
    async candidate(branch: string, path: string, pinned: (sha: string) => void = () => undefined): Promise<{ sha: string; document: Json }> {
      const sha = await step('branch', () => source.head(branch));
      pinned(sha);
      const document = await step('candidate-config', async () => parseJson(await file(sha, path)));
      return { sha, document };
    },
  };
}

function visibleField(field: Field, showValues: boolean): ScanField {
  const { before, fix, expected, observed, exception, ...info } = field;
  return { ...info, ...(exception && { exception: { owner: exception.owner, reason: exception.reason, expiresAt: exception.expiresAt } }),
    ...(showValues && { values: { before, fix, expected, ...(observed !== undefined && { observed }) } }) };
}

export async function scanRelease(source: RepositorySource, showValues: boolean, clock = Date.now): Promise<ScanResult> {
  const header: ScanHeader = {};
  let governed: string[] = [];
  const reader = snapshots(source);
  try {
    const authority = await reader.authority(header, branches => { governed = branches; });
    const { contract } = authority;
    const read = await Promise.all(governed.map(async branch => {
      let sha: string | undefined;
      try {
        const candidate = await reader.candidate(branch, contract.policy.configPath, value => { sha = value; });
        return { ok: true, branch, sha: candidate.sha, candidate: candidate.document } as const;
      } catch (error) {
        if (!(error instanceof SnapshotError)) throw error;
        return { ok: false, branch, sha, problem: error.problem } as const;
      }
    }));
    const now = clock();
    const branches: ScanBranch[] = read.map(entry => {
      if (!entry.ok) return { branch: entry.branch, ...(entry.sha && { sha: entry.sha }), problem: entry.problem,
        fields: [], status: 'manual-review' };
      const result = evaluateCandidate(contract, entry.branch, entry.candidate, now);
      return { branch: entry.branch, sha: entry.sha, status: result.status, fields: result.fields.map(field => visibleField(field, showValues)),
        ...(result.status === 'needs-repair' && { snapshot: repairSnapshot(authority, entry.branch, entry.sha, now) }) };
    });
    return { header, checkedAt: new Date(now).toISOString(), branches };
  } catch (error) {
    if (!(error instanceof SnapshotError)) throw error;
    return { header, checkedAt: new Date(clock()).toISOString(), problem: error.problem,
      branches: governed.map(branch => ({ branch, problem: error.problem, fields: [], status: 'manual-review' })) };
  }
}
