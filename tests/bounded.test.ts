import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { MAX_JSON_BYTES as MAX_BYTES } from '../src/domain/json.ts';
import { readBoundedUtf8 } from '../src/server/bounded.ts';

const encoder = new TextEncoder();

test('reads a UTF-8 file exactly at the byte limit across chunk boundaries', async () => {
  const text = 'a'.repeat(MAX_BYTES - 3) + '€';
  const raw = encoder.encode(text);
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(raw.subarray(0, MAX_BYTES - 1));
    controller.enqueue(raw.subarray(MAX_BYTES - 1));
    controller.close();
  } });
  assert.deepEqual(await readBoundedUtf8({ body }, new AbortController().signal), { raw, text });
});

test('stops and cancels a stream when another byte would exceed the limit', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_BYTES));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readBoundedUtf8({ body }, new AbortController().signal), { message: 'JSON_TOO_LARGE' });
  assert.equal(cancelled, true);
});

test('refuses malformed UTF-8 and will not use an unbounded fallback', async () => {
  await assert.rejects(readBoundedUtf8(new Response(Uint8Array.of(255)), new AbortController().signal), { message: 'INVALID_UTF8' });
  const response = { arrayBuffer() { assert.fail('unbounded read'); } };
  await assert.rejects(readBoundedUtf8(response, new AbortController().signal), { message: 'STREAM_UNAVAILABLE' });
});

test('cancels a pending body read on abort', async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const abort = new AbortController();
  const result = readBoundedUtf8({ body }, abort.signal);
  abort.abort();
  await assert.rejects(result, { message: 'TIMED_OUT' });
  assert.equal(cancelled, true);
});

test('reads a Node byte stream and destroys an oversized one', async () => {
  const body = Readable.from([Buffer.from('{"value":2}')], { objectMode: false });
  assert.equal((await readBoundedUtf8({ body }, new AbortController().signal)).text, '{"value":2}');
  const oversized = Readable.from([Buffer.alloc(MAX_BYTES), Buffer.alloc(1)], { objectMode: false });
  await assert.rejects(readBoundedUtf8({ body: oversized }, new AbortController().signal), { message: 'JSON_TOO_LARGE' });
  assert.equal(oversized.destroyed, true);
});
