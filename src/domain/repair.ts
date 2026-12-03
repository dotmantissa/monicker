import { evaluateCandidate, type Contract, type Decision } from './evaluate.ts';
import { equal, isObject, isScalar, lookup, pointerTokens, scalarType, type Json, type Scalar } from './json.ts';

export type Operation = { op: 'test' | 'replace'; path: string; value: Scalar };
export type Repair = { operations: Operation[]; changes: { pointer: string; before: Scalar; after: Scalar }[] };

function replace(document: Json, path: string, value: Scalar) {
  const tokens = pointerTokens(path);
  const key = tokens.pop();
  let current = document;
  for (const token of tokens) {
    if (!isObject(current) || !Object.hasOwn(current, token)) throw new Error('GUARD_FAILED');
    current = current[token];
  }
  if (key === undefined || !isObject(current) || !Object.hasOwn(current, key)) throw new Error('GUARD_FAILED');
  current[key] = value;
}

export function applyGuarded(document: Json, operations: Operation[]): Json {
  const copy = structuredClone(document);
  const guarded = new Set<string>();
  const replaced = new Set<string>();
  for (const { op, path, value } of operations) {
    const original = lookup(copy, path);
    if (!isScalar(original) || !isScalar(value) || scalarType(original) !== scalarType(value)) throw new Error('GUARD_FAILED');
    if (op === 'test') {
      if (replaced.size || guarded.has(path) || original !== value) throw new Error('GUARD_FAILED');
      guarded.add(path);
    } else if (op === 'replace' && guarded.has(path) && !replaced.has(path)) {
      replace(copy, path, value);
      replaced.add(path);
    } else {
      throw new Error('GUARD_FAILED');
    }
  }
  return copy;
}

export function planRepair(contract: Contract, branch: string, document: Json, decision: Decision, now: number): Repair {
  if (decision.status !== 'needs-repair') throw new Error('NOT_REPAIRABLE');
  const tests: Operation[] = [];
  const changes: Repair['changes'] = [];
  for (const field of decision.fields) {
    if (!isScalar(field.observed) || field.status === 'unverified') throw new Error('NOT_REPAIRABLE');
    tests.push({ op: 'test', path: field.pointer, value: field.observed });
    if (field.status === 'old-value') changes.push({ pointer: field.pointer, before: field.observed, after: field.expected });
  }
  const operations: Operation[] = [...tests, ...changes.map(change => ({ op: 'replace' as const, path: change.pointer, value: change.after }))];
  const proposed = applyGuarded(document, operations);
  if (!changes.length || evaluateCandidate(contract, branch, proposed, now).status !== 'matches-contract') throw new Error('GUARD_FAILED');
  for (const change of changes) replace(proposed, change.pointer, change.before);
  if (!equal(proposed, document)) throw new Error('GUARD_FAILED');
  return { operations, changes };
}
