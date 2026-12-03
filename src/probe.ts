export const FIXTURE_BRANCH = 'release/platform-smoke';
export const MAX_BYTES = 64 * 1024;

export type ProbeIssue =
  | 'INVALID_CONTEXT'
  | 'ACCESS_DENIED'
  | 'NOT_FOUND'
  | 'RETRY_LATER'
  | 'UNEXPECTED_RESPONSE'
  | 'STREAM_UNAVAILABLE'
  | 'INVALID_UTF8'
  | 'FILE_TOO_LARGE'
  | 'FIXTURE_MISMATCH'
  | 'TIMED_OUT';

export type ProbeResult =
  | { status: 'verified'; sha: string; bytes: number }
  | { status: 'incomplete'; issue: ProbeIssue };
