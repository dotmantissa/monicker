import { createHash } from 'node:crypto';
import api, { HttpError, NeedsAuthenticationError, route, type Route } from '@forge/api';
import { FIXTURE_BRANCH, type ProbeResult } from '../probe.ts';
import { ProbeError, readBoundedUtf8 } from './bounded.ts';

const FIXTURE_HASH = 'e488ee6d008d2ce329cf2d3fd2f03d9d81ce6095f82e68f1a4f5ee3f1c5b27f2';
const DEADLINE_MS = 9_000;

type ProbeContext = { workspaceId?: unknown; extension?: { repository?: { uuid?: unknown } } };

function uuid(value: unknown) {
  if (typeof value !== 'string') throw new ProbeError('INVALID_CONTEXT');
  const match = /^(?:\{([a-f\d-]{36})\}|([a-f\d-]{36}))$/i.exec(value);
  const bare = match?.[1] ?? match?.[2];
  if (!bare || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(bare)) {
    throw new ProbeError('INVALID_CONTEXT');
  }
  return encodeURIComponent(`{${bare}}`);
}

function responseIssue(status: number) {
  if (status === 401 || status === 403) return new ProbeError('ACCESS_DENIED');
  if (status === 404) return new ProbeError('NOT_FOUND');
  if (status === 429) return new ProbeError('RETRY_LATER');
  return new ProbeError('UNEXPECTED_RESPONSE');
}

async function get(path: Route, signal: AbortSignal) {
  signal.throwIfAborted();
  let response;
  try {
    response = await api.asUser().requestBitbucket(path, { method: 'GET', redirect: 'manual', signal });
  } catch (error) {
    if (error instanceof NeedsAuthenticationError) throw error;
    if (error instanceof HttpError && error.status) throw responseIssue(error.status);
    throw error;
  }
  if (response.status !== 200) throw responseIssue(response.status);
  return readBoundedUtf8(response, signal);
}

async function readFixture(context: ProbeContext, signal: AbortSignal): Promise<ProbeResult> {
  const workspace = uuid(context.workspaceId);
  const repository = uuid(context.extension?.repository?.uuid);
  const ref = encodeURIComponent(FIXTURE_BRANCH);
  const branchResponse = await get(route`/2.0/repositories/${workspace}/${repository}/refs/branches/${ref}`, signal);
  const branch: { name?: unknown; target?: { hash?: unknown } } | null = JSON.parse(branchResponse.text);
  const sha = branch?.target?.hash;
  if (branch?.name !== FIXTURE_BRANCH || typeof sha !== 'string' || !/^[a-f\d]{40}$/.test(sha)) {
    throw new ProbeError('UNEXPECTED_RESPONSE');
  }

  const small = await get(route`/2.0/repositories/${workspace}/${repository}/src/${sha}/monicker-platform/small.json`, signal);
  if (createHash('sha256').update(small.raw).digest('hex') !== FIXTURE_HASH) {
    throw new ProbeError('FIXTURE_MISMATCH');
  }

  try {
    await get(route`/2.0/repositories/${workspace}/${repository}/src/${sha}/monicker-platform/oversize.json`, signal);
  } catch (error) {
    if (error instanceof ProbeError && error.issue === 'FILE_TOO_LARGE') {
      return { status: 'verified', sha, bytes: small.raw.byteLength };
    }
    throw error;
  }
  throw new ProbeError('FIXTURE_MISMATCH');
}

export async function probePlatform(context: ProbeContext): Promise<ProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new ProbeError('TIMED_OUT')), DEADLINE_MS);
  const deadline = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  try {
    return await Promise.race([readFixture(context, controller.signal), deadline]);
  } catch (error) {
    if (error instanceof NeedsAuthenticationError) throw error;
    return { status: 'incomplete', issue: error instanceof ProbeError ? error.issue : 'UNEXPECTED_RESPONSE' };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
