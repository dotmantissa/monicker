import type { Decision, Field } from './domain/evaluate.ts';
import type { DomainIssue } from './domain/json.ts';
import type { Operation, Repair } from './domain/repair.ts';

export type ReadIssue = 'INVALID_CONTEXT' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'RETRY_LATER' | 'UNEXPECTED_RESPONSE'
  | 'STREAM_UNAVAILABLE' | 'TIMED_OUT' | 'REQUEST_LIMIT' | 'NOT_A_RAW_FILE' | 'DEFAULT_BRANCH_UNAVAILABLE'
  | 'FIX_COMMIT_MISMATCH' | 'FIX_NOT_SINGLE_PARENT';

export type Phase = 'repository' | 'policy-ref' | 'policy' | 'fix' | 'parent-config' | 'fix-config' | 'branch' | 'candidate-config';
export type Problem = { code: DomainIssue | ReadIssue; phase: Phase };
export type Repository = { name: string; url: string; id: string; defaultBranch: string };
export type ScanHeader = {
  repository?: Repository;
  policySha?: string;
  fixSha?: string;
  parentSha?: string;
  configPath?: string;
};
export type ScanField = Omit<Field, 'before' | 'fix' | 'expected' | 'observed' | 'exception'> & {
  exception?: Pick<NonNullable<Field['exception']>, 'owner' | 'reason' | 'expiresAt'>;
  values?: Pick<Field, 'before' | 'fix' | 'expected' | 'observed'>;
};
export type ScanBranch = {
  branch: string;
  sha?: string;
  status: Decision['status'];
  fields: ScanField[];
  problem?: Problem;
  snapshot?: RepairRequest;
};
export type ScanResult = {
  header: ScanHeader;
  checkedAt: string;
  branches: ScanBranch[];
  problem?: Problem;
};

export const fileUrl = (repo: Repository, sha: string, path: string) =>
  `${repo.url}/src/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;

export type RepairRequest = { branch: string; defaultBranch: string; policySha: string; candidateSha: string; snapshotId: string };
export type ReviewEnvelope = {
  schemaVersion: 1;
  purpose: 'review-only';
  repository: string;
  branch: string;
  defaultBranch: string;
  fixSha: string;
  policySha: string;
  candidateSha: string;
  path: string;
  checkedAt: string;
  nextExceptionExpiry: string | null;
  operations: Operation[];
};
export type RepairResult =
  | { status: 'ready'; envelope: ReviewEnvelope; changes: Repair['changes'] }
  | { status: 'blocked'; code: 'STALE_SNAPSHOT' | 'INVALID_REQUEST' | 'NOT_REPAIRABLE' | 'SOURCE_UNVERIFIED'; problem?: Problem };
