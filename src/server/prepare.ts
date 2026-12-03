import { evaluateCandidate } from '../domain/evaluate.ts';
import { isSha, validBranch } from '../domain/policy.ts';
import { planRepair } from '../domain/repair.ts';
import type { RepairRequest, RepairResult, ScanHeader } from '../scan.ts';
import { activeExpiries, repairSnapshot, snapshots, SnapshotError, step } from './snapshot.ts';
import type { RepositorySource } from './source.ts';

class StaleSnapshot extends Error {}

function validRequest(input: unknown): input is RepairRequest {
  if (input === null || typeof input !== 'object') return false;
  const value = input as Record<string, unknown>;
  const keys = ['branch', 'defaultBranch', 'policySha', 'candidateSha', 'snapshotId'];
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
    && validBranch(value.branch) && validBranch(value.defaultBranch) && isSha(value.policySha) && isSha(value.candidateSha)
    && typeof value.snapshotId === 'string' && /^[a-f\d]{64}$/.test(value.snapshotId);
}

export async function prepareRepair(source: RepositorySource, prior: unknown, clock = Date.now): Promise<RepairResult> {
  if (!validRequest(prior)) return { status: 'blocked', code: 'INVALID_REQUEST' };
  const header: ScanHeader = {};
  const reader = snapshots(source);
  const authorityMoved = () => (header.repository && header.repository.defaultBranch !== prior.defaultBranch)
    || (header.policySha && header.policySha !== prior.policySha);
  try {
    const authority = await reader.authority(header);
    const { contract } = authority;
    if (authorityMoved() || !contract.policy.branches.includes(prior.branch)) throw new StaleSnapshot();
    const { sha, document } = await reader.candidate(prior.branch, contract.policy.configPath, observed => {
      if (observed !== prior.candidateSha) throw new StaleSnapshot();
    });
    const now = clock();
    if (repairSnapshot(authority, prior.branch, sha, now).snapshotId !== prior.snapshotId) throw new StaleSnapshot();
    const decision = evaluateCandidate(contract, prior.branch, document, now);
    if (decision.status !== 'needs-repair') return { status: 'blocked', code: 'NOT_REPAIRABLE' };
    let repair;
    try { repair = planRepair(contract, prior.branch, document, decision, now); }
    catch { return { status: 'blocked', code: 'NOT_REPAIRABLE' }; }

    const latestRepo = await step('repository', () => source.repository());
    if (latestRepo.id !== authority.repository.id || latestRepo.defaultBranch !== authority.repository.defaultBranch) throw new StaleSnapshot();
    const [latestPolicySha, latestCandidate] = await Promise.all([
      step('policy-ref', () => source.head(latestRepo.defaultBranch)),
      step('branch', () => source.head(prior.branch)),
    ]);
    const checked = clock();
    if (latestPolicySha !== authority.policySha || latestCandidate !== sha
      || repairSnapshot(authority, prior.branch, sha, checked).snapshotId !== prior.snapshotId) throw new StaleSnapshot();

    return { status: 'ready', changes: repair.changes, envelope: { schemaVersion: 1, purpose: 'review-only',
      repository: latestRepo.name, branch: prior.branch, defaultBranch: latestRepo.defaultBranch, path: contract.policy.configPath,
      fixSha: contract.policy.fixCommit, policySha: authority.policySha, candidateSha: sha, checkedAt: new Date(checked).toISOString(),
      nextExceptionExpiry: activeExpiries(authority, prior.branch, checked)[0] ?? null, operations: repair.operations } };
  } catch (error) {
    if (error instanceof StaleSnapshot || authorityMoved()) return { status: 'blocked', code: 'STALE_SNAPSHOT' };
    if (error instanceof SnapshotError) return { status: 'blocked', code: 'SOURCE_UNVERIFIED', problem: error.problem };
    throw error;
  }
}
