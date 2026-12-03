import { setTimeout as delay } from 'node:timers/promises';
import api, { HttpError, NeedsAuthenticationError, route, type APIResponse, type RequestProductMethod, type Route } from '@forge/api';
import { ContractError, MAX_JSON_BYTES } from '../domain/json.ts';
import { isSha, POLICY_PATH, validBranch, validConfigPath } from '../domain/policy.ts';
import type { Repository } from '../scan.ts';
import { discardBody, readBoundedUtf8 } from './bounded.ts';
import { SourceError, type RepositorySource } from './source.ts';

export const MAX_REQUESTS = 18;
const CONCURRENCY = 3;
const DEADLINE_MS = 9_000;

type RepositoryContext = { workspaceId?: unknown; extension?: { repository?: { uuid?: unknown } } };
type RouteType = 'repository' | 'ref' | 'commit' | 'file-meta' | 'file';

function uuid(value: unknown) {
  const match = typeof value === 'string'
    && /^(?:\{([a-f\d-]{36})\}|([a-f\d-]{36}))$/i.exec(value);
  const bare = match && (match[1] ?? match[2]);
  return bare && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(bare) ? `{${bare.toLowerCase()}}` : undefined;
}

function httpError(status: number) {
  if (status === 401 || status === 403) return new SourceError('ACCESS_DENIED');
  if (status === 404) return new SourceError('NOT_FOUND');
  if (status === 429) return new SourceError('RETRY_LATER');
  return new SourceError('UNEXPECTED_RESPONSE');
}

function withinDeadline<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new SourceError('TIMED_OUT'));
  return new Promise((resolve, reject) => {
    const timeout = () => reject(new SourceError('TIMED_OUT'));
    signal.addEventListener('abort', timeout, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw new SourceError('TIMED_OUT');
      return work();
    }).then(resolve, reject).then(() => signal.removeEventListener('abort', timeout));
  });
}

export function createBitbucketSource(
  context: RepositoryContext,
  request: RequestProductMethod = (path, options) => api.asUser().requestBitbucket(path, options),
): RepositorySource {
  const started = performance.now();
  const signal = AbortSignal.timeout(DEADLINE_MS);
  let calls = 0;
  let active = 0;
  let retried = false;

  const workspace = uuid(context.workspaceId);
  const repo = uuid(context.extension?.repository?.uuid);
  function prefix() {
    if (!workspace || !repo) throw new SourceError('INVALID_CONTEXT');
    return route`/2.0/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}`;
  }

  async function get(kind: RouteType, path: Route) {
    if (active >= CONCURRENCY) throw new SourceError('REQUEST_LIMIT');
    active++;
    const requestStarted = performance.now();
    let status: number | undefined;
    try {
      while (true) {
        if (calls >= MAX_REQUESTS) throw new SourceError('REQUEST_LIMIT');
        if (signal.aborted) throw new SourceError('TIMED_OUT');
        calls++;
        let response: APIResponse;
        try {
          response = await withinDeadline(async () => {
            const received = await request(path, { method: 'GET', redirect: 'manual', signal });
            if (signal.aborted) {
              discardBody(received);
              throw new SourceError('TIMED_OUT');
            }
            return received;
          }, signal);
        } catch (error) {
          if (error instanceof NeedsAuthenticationError || error instanceof SourceError) throw error;
          if (error instanceof HttpError && error.status) throw httpError(error.status);
          throw new SourceError('UNEXPECTED_RESPONSE');
        }
        status = response.status;
        if ([502, 503, 504].includes(status) && !retried && calls < MAX_REQUESTS && performance.now() - started < DEADLINE_MS - 1000) {
          retried = true;
          discardBody(response);
          try { await delay(150, undefined, { signal }); }
          catch { throw new SourceError('TIMED_OUT'); }
          continue;
        }
        if (status !== 200) {
          discardBody(response);
          throw httpError(status);
        }
        return await withinDeadline(() => readBoundedUtf8(response, signal), signal);
      }
    } finally {
      active--;
      console.info('monicker.read', { kind, status, elapsedMs: Math.round(performance.now() - requestStarted), calls });
    }
  }

  async function metadata(kind: Exclude<RouteType, 'file'>, path: Route) {
    const { text } = await get(kind, path);
    try { return JSON.parse(text); } catch { throw new SourceError('UNEXPECTED_RESPONSE'); }
  }

  return {
    async repository(): Promise<Repository> {
      const value = await metadata('repository', prefix());
      if (uuid(value?.uuid) !== repo || uuid(value?.workspace?.uuid) !== workspace
        || typeof value?.full_name !== 'string' || !/^[a-z\d_-]+\/[a-z\d._-]+$/i.test(value.full_name)
        || value.full_name.includes('..')) throw new SourceError('UNEXPECTED_RESPONSE');
      if (!validBranch(value.mainbranch?.name)) throw new SourceError('DEFAULT_BRANCH_UNAVAILABLE');
      return { id: `${workspace}/${repo}`, name: value.full_name,
        url: `https://bitbucket.org/${value.full_name}`, defaultBranch: value.mainbranch.name };
    },
    async head(branch) {
      if (!validBranch(branch)) throw new SourceError('UNEXPECTED_RESPONSE');
      const value = await metadata('ref', route`${prefix()}/refs/branches/${encodeURIComponent(branch)}`);
      if (value?.name !== branch || !isSha(value.target?.hash)) throw new SourceError('UNEXPECTED_RESPONSE');
      return value.target.hash;
    },
    async parent(fix) {
      if (!isSha(fix)) throw new SourceError('FIX_COMMIT_MISMATCH');
      const value = await metadata('commit', route`${prefix()}/commit/${fix}`);
      if (value?.hash !== fix) throw new SourceError('FIX_COMMIT_MISMATCH');
      if (!Array.isArray(value.parents) || value.parents.length !== 1 || !isSha(value.parents[0]?.hash)
        || value.parents[0].hash === fix) throw new SourceError('FIX_NOT_SINGLE_PARENT');
      return value.parents[0].hash;
    },
    async file(sha, path) {
      if (!isSha(sha) || (path !== POLICY_PATH && !validConfigPath(path))) throw new SourceError('UNEXPECTED_RESPONSE');
      const base = route`${prefix()}/src/${sha}`;
      const rawPath = path.split('/').reduce((last, segment) => route`${last}/${encodeURIComponent(segment)}`, base);
      const info = await metadata('file-meta', route`${rawPath}?format=meta`);
      if (info?.type !== 'commit_file' || info.path !== path || info.commit?.hash !== sha
        || !Array.isArray(info.attributes) || !info.attributes.every((attribute: unknown) => attribute === 'executable')
        || !Number.isSafeInteger(info.size) || info.size < 0) throw new SourceError('NOT_A_RAW_FILE');
      if (info.size > MAX_JSON_BYTES) throw new ContractError('JSON_TOO_LARGE');
      const { raw } = await get('file', rawPath);
      if (raw.byteLength !== info.size) throw new SourceError('UNEXPECTED_RESPONSE');
      return raw;
    },
  };
}
