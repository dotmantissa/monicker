def pointer($tokens): $tokens | map("/" + (gsub("~"; "~0") | gsub("/"; "~1"))) | join("");
def scalar: type != "array" and type != "object";

def delta($before; $fix; $tokens):
  if $before == $fix then []
  elif ($before | type) == "object" and ($fix | type) == "object" and ($before | keys) == ($fix | keys)
  then [($before | keys[]) as $key | delta($before[$key]; $fix[$key]; $tokens + [$key])[]]
  elif ($before | scalar) and ($fix | scalar) and ($before | type) == ($fix | type) and ($tokens | length) > 0
  then [{tokens: $tokens, pointer: pointer($tokens), before: $before, fix: $fix}]
  else error("UNSUPPORTED_DELTA") end;

def lookup($document; $tokens):
  reduce $tokens[] as $key ({found: true, value: $document};
    if .found and (.value | type) == "object" and (.value | has($key)) then .value = .value[$key]
    else {found: false} end);

def fields($document; $changes; $active):
  [$changes[] as $change |
    lookup($document; $change.tokens) as $seen |
    ($active | map(select(.pointer == $change.pointer)) | first) as $rule |
    (if $rule then $rule.expectedValue else $change.fix end) as $expected |
    $change + {observed: $seen.value, expected: $expected, status:
      (if $seen.found and $seen.value == $expected then (if $rule then "expected-difference" else "matches-fix" end)
       elif $rule or ($seen.found | not) then "unverified"
       elif $seen.value == $change.before then "old-value"
       else "unverified" end)}];

def outcome:
  if any(.[]; .status == "unverified") then "manual-review"
  elif any(.[]; .status == "old-value") then "needs-repair"
  else "matches-contract" end;

def guarded($document; $checked; $changes; $active):
  ($checked | map(select(.status == "old-value"))) as $old |
  (reduce $old[] as $field ($document; setpath($field.tokens; $field.expected))) as $patched |
  ($old | map(.tokens)) as $edits |
  if (fields($patched; $changes; $active) | outcome) == "matches-contract"
    and ($patched | delpaths($edits)) == ($document | delpaths($edits))
  then ($checked | map({op: "test", path: .pointer, value: .observed}))
       + ($old | map({op: "replace", path: .pointer, value: .expected}))
  else error("GUARD_FAILED") end;

. as $input |
if ($input.parent | type) != "object" or ($input.fix | type) != "object" then error("UNSUPPORTED_DELTA") else . end |
delta($input.parent; $input.fix; []) as $changes |
if ($changes | length) == 0 then error("EMPTY_DELTA")
elif ($changes | length) > 20 then error("DELTA_LIMIT")
elif any($changes[]; (.pointer | utf8bytelength) > 2048) then error("UNSAFE_PATH")
else . end |
if any($input.exceptions[]; . as $rule | [ $changes[] | select(.pointer == $rule.pointer
  and (.fix | type) == ($rule.expectedValue | type) and .fix != $rule.expectedValue) ] | length != 1)
then error("INVALID_EXCEPTION") else . end |
{policySha: $input.policySha, fixSha: $input.fixSha, configPath: $input.path, checkedAt: $input.checkedAt,
  branches: [$input.candidates[] as $candidate |
    if $candidate.problem then ($candidate | del(.document)) + {status: "manual-review", fields: []}
    else ($input.exceptions | map(select(.branch == $candidate.branch and .expires > $input.now))) as $active |
      fields($candidate.document; $changes; $active) as $checked |
      ($checked | outcome) as $status |
      {branch: $candidate.branch, sha: $candidate.sha, status: $status, fields: ($checked | map({pointer, status}))}
      + (if $status == "needs-repair" and $candidate.branch == $input.reviewBranch
        then {review: {purpose: "review-only", operations: guarded($candidate.document; $checked; $changes; $active)}} else {} end)
    end]}
