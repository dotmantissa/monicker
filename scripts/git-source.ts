import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { ContractError, MAX_JSON_BYTES } from '../src/domain/json.ts';
import { isSha, POLICY_PATH, validBranch, validConfigPath } from '../src/domain/policy.ts';
import { SourceError, type RepositorySource } from '../src/server/source.ts';
import { gitEnvironment } from './git-env.ts';

export function gitSource(directory: string, defaultBranch: string): RepositorySource {
  function git(...args: string[]) {
    try {
      return execFileSync('git', ['-C', directory, ...args], {
        env: gitEnvironment(), maxBuffer: MAX_JSON_BYTES * 2,
        stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
      });
    } catch {
      throw new SourceError('NOT_FOUND');
    }
  }
  return {
    async repository() {
      if (!validBranch(defaultBranch)) throw new SourceError('DEFAULT_BRANCH_UNAVAILABLE');
      const id = git('rev-parse', '--absolute-git-dir').toString().trim();
      return { id, name: basename(directory), url: '', defaultBranch };
    },
    async head(branch) {
      if (!validBranch(branch)) throw new SourceError('NOT_FOUND');
      const sha = git('rev-parse', '--verify', `refs/heads/${branch}^{commit}`).toString().trim();
      if (!isSha(sha)) throw new SourceError('UNEXPECTED_RESPONSE');
      return sha;
    },
    async parent(fix) {
      if (!isSha(fix)) throw new SourceError('FIX_COMMIT_MISMATCH');
      const [actual, ...parents] = git('rev-list', '--parents', '-n', '1', fix).toString().trim().split(' ');
      if (actual !== fix) throw new SourceError('FIX_COMMIT_MISMATCH');
      if (parents.length !== 1 || !isSha(parents[0])) throw new SourceError('FIX_NOT_SINGLE_PARENT');
      return parents[0];
    },
    async file(sha, path) {
      if (!isSha(sha) || (path !== POLICY_PATH && !validConfigPath(path))) throw new SourceError('NOT_FOUND');
      const entry = git('ls-tree', sha, '--', path).toString();
      if (!entry) throw new SourceError('NOT_FOUND');
      const [modeAndId, name] = entry.trimEnd().split('\t');
      if (!/^100(644|755) blob [0-9a-f]{40}$/.test(modeAndId) || name !== path) throw new SourceError('NOT_A_RAW_FILE');
      const spec = `${sha}:${path}`;
      const bytes = Number(git('cat-file', '-s', spec).toString().trim());
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new SourceError('UNEXPECTED_RESPONSE');
      if (bytes > MAX_JSON_BYTES) throw new ContractError('JSON_TOO_LARGE');
      const raw = git('cat-file', 'blob', spec);
      if (raw.length !== bytes) throw new SourceError('UNEXPECTED_RESPONSE');
      return raw;
    },
  };
}
