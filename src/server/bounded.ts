import { Readable } from 'node:stream';
import { ContractError, MAX_JSON_BYTES } from '../domain/json.ts';
import { SourceError } from './source.ts';

export async function readBoundedUtf8(response: object, signal: AbortSignal) {
  const body: unknown = Reflect.get(response, 'body');
  const stream = body instanceof ReadableStream ? body : body instanceof Readable ? Readable.toWeb(body) : null;
  if (!stream) throw new SourceError('STREAM_UNAVAILABLE');

  const reader = stream.getReader();
  const buffer = new Uint8Array(MAX_JSON_BYTES);
  let bytes = 0;
  let complete = false;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });

  try {
    while (true) {
      if (signal.aborted) throw new SourceError('TIMED_OUT');
      const chunk = await reader.read();
      if (signal.aborted) throw new SourceError('TIMED_OUT');
      if (chunk.done) {
        complete = true;
        break;
      }
      if (!(chunk.value instanceof Uint8Array)) throw new SourceError('UNEXPECTED_RESPONSE');
      if (chunk.value.byteLength > MAX_JSON_BYTES - bytes) throw new ContractError('JSON_TOO_LARGE');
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
    return { raw, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw) };
  } catch {
    throw new ContractError('INVALID_UTF8');
  }
}

export function discardBody(response: object) {
  const body: unknown = Reflect.get(response, 'body');
  if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => undefined);
  if (body instanceof Readable) body.destroy();
}
