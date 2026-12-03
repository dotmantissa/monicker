import { ContractError, equal, isObject, isScalar, lookup, pointer, pointerTokens, scalarType, type Json, type Scalar } from './json.ts';
import { MAX_FIELDS, type Exception, type Policy } from './policy.ts';

export type Change = { pointer: string; before: Scalar; fix: Scalar };
export type Contract = { policy: Policy; changes: Change[] };
export type Field = Change & {
  status: 'matches-fix' | 'expected-difference' | 'old-value' | 'unverified';
  expected: Scalar;
  observed?: Scalar;
  reason: 'FIX_VALUE' | 'ACTIVE_EXCEPTION' | 'PRE_FIX_VALUE' | 'POINTER_MISSING' | 'VALUE_UNEXPECTED' | 'EXCEPTION_MISMATCH';
  exception?: Exception;
};
export type Decision = { status: 'matches-contract' | 'needs-repair' | 'manual-review'; fields: Field[] };

export function bindContract(policy: Policy, parent: Json, fix: Json): Contract {
  if (!isObject(parent) || !isObject(fix)) throw new ContractError('UNSUPPORTED_DELTA');
  const changes: Change[] = [];
  function visit(before: Json, after: Json, tokens: string[]) {
    if (equal(before, after)) return;
    if (isObject(before) && isObject(after)) {
      const keys = Object.keys(before).sort();
      if (keys.length !== Object.keys(after).length || keys.some(key => !Object.hasOwn(after, key))) {
        throw new ContractError('UNSUPPORTED_DELTA');
      }
      for (const key of keys) visit(before[key], after[key], [...tokens, key]);
      return;
    }
    if (!isScalar(before) || !isScalar(after) || scalarType(before) !== scalarType(after)) {
      throw new ContractError('UNSUPPORTED_DELTA');
    }
    if (changes.length >= MAX_FIELDS) throw new ContractError('DELTA_LIMIT');
    const path = pointer(tokens);
    pointerTokens(path);
    changes.push({ pointer: path, before, fix: after });
  }
  visit(parent, fix, []);
  if (!changes.length) throw new ContractError('EMPTY_DELTA');
  for (const rule of policy.exceptions) {
    const change = changes.find(entry => entry.pointer === rule.pointer);
    if (!change || scalarType(change.fix) !== scalarType(rule.expectedValue) || change.fix === rule.expectedValue) {
      throw new ContractError('INVALID_EXCEPTION');
    }
  }
  return { policy, changes };
}

export function evaluateCandidate(contract: Contract, branch: string, observed: Json, now: number): Decision {
  const active = new Map(contract.policy.exceptions
    .filter(rule => rule.branch === branch && now < Date.parse(rule.expiresAt))
    .map(rule => [rule.pointer, rule]));
  const fields = contract.changes.map((change): Field => {
    const actual = lookup(observed, change.pointer);
    const exception = active.get(change.pointer);
    const expected = exception ? exception.expectedValue : change.fix;
    const source = { ...change, expected, ...(isScalar(actual) && { observed: actual }), ...(exception && { exception }) };
    if (actual === expected) return exception
      ? { ...source, status: 'expected-difference', reason: 'ACTIVE_EXCEPTION' }
      : { ...source, status: 'matches-fix', reason: 'FIX_VALUE' };
    if (exception) return { ...source, status: 'unverified', reason: 'EXCEPTION_MISMATCH' };
    if (actual === change.before) return { ...source, status: 'old-value', reason: 'PRE_FIX_VALUE' };
    return { ...source, status: 'unverified', reason: actual === undefined ? 'POINTER_MISSING' : 'VALUE_UNEXPECTED' };
  });
  return { fields, status: fields.some(field => field.status === 'unverified') ? 'manual-review'
    : fields.some(field => field.status === 'old-value') ? 'needs-repair' : 'matches-contract' };
}
