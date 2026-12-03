import { ContractError, isObject, isScalar, parseJson, pointerTokens, type JsonObject, type Scalar } from './json.ts';

export const POLICY_PATH = '.monicker/policy.json';
export const MAX_FIELDS = 20;
export const isSha = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{40}$/.test(value);

export type Exception = {
  branch: string;
  pointer: string;
  expectedValue: Scalar;
  owner: string;
  reason: string;
  expiresAt: string;
};

export type Policy = {
  schemaVersion: 1;
  fixCommit: string;
  configPath: string;
  branches: string[];
  exceptions: Exception[];
};

export function validBranch(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 120 || value.includes('..')) return false;
  const segments = value.split('/');
  return segments.length <= 10 && segments.every(segment => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(segment)
    && !segment.endsWith('.') && !segment.endsWith('.lock'));
}

export function validConfigPath(value: unknown): value is string {
  if (typeof value !== 'string' || value === POLICY_PATH || value.includes('..') || !value.endsWith('.json')) return false;
  const segments = value.split('/');
  return segments.length <= 8 && segments.every(segment => /^[a-zA-Z0-9._-]{1,64}$/.test(segment)
    && segment !== '.' && segment !== '..');
}

function exact(object: JsonObject, keys: string[]) {
  return Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
}

function note(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim() !== '' && !/[\u0000-\u001f\u007f]/.test(value);
}

function utc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

export function readPolicy(raw: Uint8Array, defaultBranch: string): Policy {
  const value = parseJson(raw);
  if (!isObject(value)) throw new ContractError('INVALID_POLICY');
  if (typeof value.schemaVersion === 'number' && value.schemaVersion !== 1) throw new ContractError('UNSUPPORTED_VERSION');
  const { schemaVersion, fixCommit, configPath, branches, exceptions } = value;
  if (!exact(value, ['schemaVersion', 'fixCommit', 'configPath', 'branches', 'exceptions'])
    || schemaVersion !== 1 || !isSha(fixCommit) || !validConfigPath(configPath)
    || !Array.isArray(branches) || branches.length < 1 || branches.length > 3 || !branches.every(validBranch)
    || branches.includes(defaultBranch) || new Set(branches).size !== branches.length
    || !Array.isArray(exceptions) || exceptions.length > branches.length * MAX_FIELDS) {
    throw new ContractError('INVALID_POLICY');
  }
  const seen = new Set<string>();
  const parsed = exceptions.map(rule => {
    if (!isObject(rule) || !exact(rule, ['branch', 'pointer', 'expectedValue', 'owner', 'reason', 'expiresAt'])) {
      throw new ContractError('INVALID_EXCEPTION');
    }
    const { branch, pointer, expectedValue, owner, reason, expiresAt } = rule;
    if (!validBranch(branch) || !branches.includes(branch) || typeof pointer !== 'string'
      || !isScalar(expectedValue) || !note(owner, 80) || !note(reason, 320) || !utc(expiresAt)) {
      throw new ContractError('INVALID_EXCEPTION');
    }
    pointerTokens(pointer);
    const key = JSON.stringify([branch, pointer]);
    if (seen.has(key)) throw new ContractError('INVALID_EXCEPTION');
    seen.add(key);
    return { branch, pointer, expectedValue, owner, reason, expiresAt };
  });
  return { schemaVersion, fixCommit, configPath, branches, exceptions: parsed };
}
