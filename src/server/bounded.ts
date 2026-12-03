import { MAX_BYTES, type ProbeIssue } from '../probe.ts';

export class ProbeError extends Error {
  readonly issue: ProbeIssue;

  constructor(issue: ProbeIssue) {
    super(issue);
    this.issue = issue;
  }
}

export async function readBoundedUtf8(response: object, signal: AbortSignal) {
  const body: unknown = Reflect.get(response, 'body');
  if (!(body instanceof ReadableStream)) throw new ProbeError('STREAM_UNAVAILABLE');

  const reader = body.getReader();
  const buffer = new Uint8Array(MAX_BYTES);
  let bytes = 0;
  let complete = false;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });

  try {
    while (true) {
      if (signal.aborted) throw new ProbeError('TIMED_OUT');
      const chunk = await reader.read();
      if (signal.aborted) throw new ProbeError('TIMED_OUT');
      if (chunk.done) {
        complete = true;
        break;
      }
      if (!(chunk.value instanceof Uint8Array)) throw new ProbeError('UNEXPECTED_RESPONSE');
      if (chunk.value.byteLength > MAX_BYTES - bytes) throw new ProbeError('FILE_TOO_LARGE');
      buffer.set(chunk.value, bytes);
      bytes += chunk.value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }

  const raw = buffer.subarray(0, bytes);
  try {
    return { raw, text: new TextDecoder('utf-8', { fatal: true }).decode(raw) };
  } catch {
    throw new ProbeError('INVALID_UTF8');
  }
}
