export const MAX_JSON_BYTES = 64 * 1024;
export const MAX_DEPTH = 16;
const MAX_POINTER_BYTES = 2048;

export type Scalar = null | boolean | number | string;
export type Json = Scalar | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

export type DomainIssue = 'JSON_TOO_LARGE' | 'INVALID_UTF8' | 'INVALID_JSON' | 'DUPLICATE_KEY' | 'DEPTH_LIMIT'
  | 'UNSAFE_NUMBER' | 'UNSAFE_PATH' | 'INVALID_POLICY' | 'UNSUPPORTED_VERSION' | 'INVALID_EXCEPTION'
  | 'UNSUPPORTED_DELTA' | 'EMPTY_DELTA' | 'DELTA_LIMIT';

export class ContractError extends Error {
  readonly code: DomainIssue;

  constructor(code: DomainIssue) {
    super(code);
    this.code = code;
  }
}

const dangerousKeys = new Set(['__proto__', 'prototype', 'constructor']);
export const safeKey = (key: string) => !dangerousKeys.has(key) && key.isWellFormed();
export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const isScalar = (value: Json | undefined): value is Scalar =>
  value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string';
export const scalarType = (value: Scalar) => value === null ? 'null' : typeof value;

export function parseJson(bytes: Uint8Array): Json {
  if (bytes.byteLength > MAX_JSON_BYTES) throw new ContractError('JSON_TOO_LARGE');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ContractError('INVALID_UTF8');
  }
  let offset = 0;
  const invalid = () => { throw new ContractError('INVALID_JSON'); };
  function whitespace() {
    while (text[offset] === ' ' || text[offset] === '\t' || text[offset] === '\n' || text[offset] === '\r') offset++;
  }
  function string(): string {
    const start = offset++;
    while (offset < text.length) {
      const char = text[offset++];
      if (char === '\\') {
        offset++;
      } else if (char === '"') {
        let decoded: string;
        try { decoded = JSON.parse(text.slice(start, offset)); } catch { return invalid(); }
        if (!decoded.isWellFormed()) return invalid();
        return decoded;
      }
    }
    return invalid();
  }
  function number(): number {
    const matcher = /[-+\d.eE]+/y;
    matcher.lastIndex = offset;
    const lexeme = matcher.exec(text)?.[0];
    if (!lexeme || !/^(?:0|-?[1-9]\d*)$/.test(lexeme)) throw new ContractError('UNSAFE_NUMBER');
    const value = Number(lexeme);
    if (!Number.isSafeInteger(value)) throw new ContractError('UNSAFE_NUMBER');
    offset = matcher.lastIndex;
    return value;
  }
  function value(depth: number): Json {
    whitespace();
    const char = text[offset];
    if (char === '"') return string();
    if (char === '-' || (char >= '0' && char <= '9')) return number();
    for (const [literal, primitive] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(literal, offset)) {
        offset += literal.length;
        return primitive;
      }
    }
    if (char !== '{' && char !== '[') return invalid();
    if (depth >= MAX_DEPTH) throw new ContractError('DEPTH_LIMIT');
    const object = char === '{';
    const closing = object ? '}' : ']';
    const entries: JsonObject = Object.create(null);
    const items: Json[] = [];
    offset++;
    whitespace();
    if (text[offset] !== closing) {
      while (true) {
        if (object) {
          if (text[offset] !== '"') return invalid();
          const key = string();
          if (!safeKey(key)) throw new ContractError('UNSAFE_PATH');
          if (Object.hasOwn(entries, key)) throw new ContractError('DUPLICATE_KEY');
          whitespace();
          if (text[offset++] !== ':') return invalid();
          entries[key] = value(depth + 1);
        } else {
          items.push(value(depth + 1));
        }
        whitespace();
        if (text[offset] !== ',') break;
        offset++;
        whitespace();
      }
    }
    if (text[offset++] !== closing) return invalid();
    return object ? entries : items;
  }
  const document = value(0);
  whitespace();
  if (offset !== text.length) return invalid();
  return document;
}

export function equal(left: Json, right: Json): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  }
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

export function pointer(tokens: string[]) {
  return tokens.map(token => '/' + token.replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

export function pointerTokens(path: string): string[] {
  if (!path.startsWith('/') || /~(?![01])/.test(path) || new TextEncoder().encode(path).byteLength > MAX_POINTER_BYTES) {
    throw new ContractError('UNSAFE_PATH');
  }
  const tokens = path.slice(1).split('/').map(token => token.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (tokens.length > MAX_DEPTH || !tokens.every(safeKey) || pointer(tokens) !== path) throw new ContractError('UNSAFE_PATH');
  return tokens;
}

export function lookup(document: Json, path: string): Json | undefined {
  let current = document;
  for (const token of pointerTokens(path)) {
    if (!isObject(current) || !Object.hasOwn(current, token)) return undefined;
    current = current[token];
  }
  return current;
}
