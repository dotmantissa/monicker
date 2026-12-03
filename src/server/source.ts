import type { ReadIssue, Repository } from '../scan.ts';

export interface RepositorySource {
  repository(): Promise<Repository>;
  head(branch: string): Promise<string>;
  parent(fix: string): Promise<string>;
  file(sha: string, path: string): Promise<Uint8Array>;
}

export class SourceError extends Error {
  readonly code: ReadIssue;

  constructor(code: ReadIssue) {
    super(code);
    this.code = code;
  }
}
