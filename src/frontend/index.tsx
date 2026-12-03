import { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Code, CodeBlock, DynamicTable, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { POLICY_PATH } from '../domain/policy.ts';
import type { Scalar } from '../domain/json.ts';
import { fileUrl, type Problem, type RepairRequest, type RepairResult, type ScanBranch, type ScanField, type ScanHeader, type ScanResult } from '../scan.ts';

const branchLabels = {
  'needs-repair': 'Needs repair', 'manual-review': 'Manual review', 'matches-contract': 'Matches contract',
} as const;
const appearances = { 'needs-repair': 'moved', 'manual-review': 'default', 'matches-contract': 'success' } as const;
const fieldLabels = {
  'matches-fix': 'Matches fix', 'expected-difference': 'Expected difference', 'old-value': 'Old value', 'unverified': 'Unverified',
} as const;
const phases: Record<Problem['phase'], string> = {
  repository: 'the repository', 'policy-ref': 'the default branch', policy: 'the policy and reference delta',
  fix: 'the nominated commit', 'parent-config': 'the parent’s config', 'fix-config': 'the fix’s config',
  branch: 'the target branch', 'candidate-config': 'the target’s config',
};

async function call<Result extends Record<string, unknown>>(name: string, payload?: Record<string, unknown>): Promise<Result> {
  const response = await invoke<Result>(name, payload);
  return ('body' in response && typeof response.body === 'object' && response.body !== null ? response.body : response) as Result;
}

function explanation(problem: Problem) {
  switch (problem.code) {
    case 'NOT_FOUND': return 'Check that the pinned ref and path exist and that you can read them.';
    case 'ACCESS_DENIED': return 'Check your Bitbucket repository access before scanning again.';
    case 'RETRY_LATER': return 'Bitbucket is throttling reads. Wait briefly, then scan again.';
    case 'TIMED_OUT': case 'REQUEST_LIMIT': return 'The read budget was exhausted. Scan again before acting.';
    case 'STREAM_UNAVAILABLE': return 'Forge did not expose a bounded response stream. No unbounded read was attempted.';
    case 'JSON_TOO_LARGE': return 'A JSON document exceeded 64 KiB. Reduce its size or check it manually.';
    case 'FIX_NOT_SINGLE_PARENT': return 'Nominate a commit with exactly one parent.';
    default: return 'Inspect the linked policy or pinned source before making a change.';
  }
}

function ProblemText({ problem }: { problem: Problem }) {
  return <Text>Could not verify {phases[problem.phase]}. {explanation(problem)} <Code>{problem.code}</Code></Text>;
}

function ContractHeader({ header, checkedAt }: { header: ScanHeader; checkedAt: string }) {
  const { repository, policySha, fixSha, parentSha, configPath } = header;
  return (
    <Stack space="space.075">
      <Heading as="h2">Pinned contract</Heading>
      {repository && <Text>Repository: <Link href={repository.url}>{repository.name}</Link> · Policy branch: <Code>{repository.defaultBranch}</Code></Text>}
      <Text>Policy file: <Code>{POLICY_PATH}</Code>{repository && policySha && <> · <Link href={fileUrl(repository, policySha, POLICY_PATH)}>{policySha}</Link></>}</Text>
      {configPath && <Text>Selected config: <Code>{configPath}</Code></Text>}
      {repository && fixSha && <Text>Fix commit: <Link href={`${repository.url}/commits/${fixSha}`}>{fixSha}</Link></Text>}
      {repository && parentSha && <Text>Parent commit: <Link href={`${repository.url}/commits/${parentSha}`}>{parentSha}</Link></Text>}
      <Text>Checked at <Code>{checkedAt}</Code> UTC</Text>
    </Stack>
  );
}

function DecisionMatrix({ branches }: { branches: ScanBranch[] }) {
  const pointers = [...new Set(branches.flatMap(branch => branch.fields.map(field => field.pointer)))];
  if (pointers.length === 0) return null;
  return <DynamicTable caption="Field decisions by branch"
    head={{ cells: [{ key: 'pointer', content: 'JSON pointer' }, ...branches.map(branch => ({ key: branch.branch, content: branch.branch }))] }}
    rows={pointers.map(pointer => ({ key: pointer, cells: [{ content: <Code>{pointer}</Code> }, ...branches.map(branch => {
      const field = branch.fields.find(item => item.pointer === pointer);
      return { content: field ? fieldLabels[field.status] : 'Not verified' };
    })] }))} />;
}

const valueText = (value: Scalar | undefined) => value === undefined ? 'Unavailable' : JSON.stringify(value);

function Evidence({ field }: { field: ScanField }) {
  return (
    <Stack space="space.050">
      <Text><Code>{field.pointer}</Code> · {fieldLabels[field.status]} · <Code>{field.reason}</Code></Text>
      {field.exception && <Text>Policy exception: {field.exception.owner} — {field.exception.reason}. Expires <Code>{field.exception.expiresAt}</Code>.</Text>}
      {field.values && <Text>Before: <Code>{valueText(field.values.before)}</Code> · Fix: <Code>{valueText(field.values.fix)}</Code>
        {' · Expected: '}<Code>{valueText(field.values.expected)}</Code> · Observed: <Code>{valueText(field.values.observed)}</Code></Text>}
    </Stack>
  );
}

function BranchDetail({ branch, header, showValues, repair, openRepair, closeRepair }: { branch: ScanBranch; header: ScanHeader;
  showValues: boolean; repair: RepairRequest | null; openRepair: (snapshot: RepairRequest) => void; closeRepair: () => void }) {
  const [expanded, setExpanded] = useState(showValues);
  const { sha, status, problem, snapshot } = branch;
  const { repository, configPath } = header;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading as="h3">{branch.branch}</Heading>
        <Lozenge appearance={appearances[status]}>{branchLabels[status]}</Lozenge>
      </Inline>
      {sha && <Text>Candidate commit: {repository && configPath ? <Link href={fileUrl(repository, sha, configPath)}>{sha}</Link> : <Code>{sha}</Code>}</Text>}
      {!sha && repository && <Text><Link href={`${repository.url}/branch/${encodeURIComponent(branch.branch)}`}>Inspect branch in Bitbucket</Link></Text>}
      {problem && <ProblemText problem={problem} />}
      {!problem && status === 'manual-review' && <Text>Inspect the unverified pointer or exception before changing this branch.</Text>}
      {branch.fields.length > 0 && <Button onClick={() => setExpanded(!expanded)}>{expanded ? 'Hide evidence' : 'Show evidence'}</Button>}
      {expanded && branch.fields.map(field => <Evidence key={field.pointer} field={field} />)}
      {snapshot && repair?.snapshotId !== snapshot.snapshotId && <Button onClick={() => openRepair(snapshot)}>Review repair for {branch.branch}</Button>}
      {repair && repair.snapshotId === snapshot?.snapshotId && <RepairPanel key={repair.snapshotId} snapshot={repair} close={closeRepair} />}
    </Stack>
  );
}

const priority: Record<ScanBranch['status'], number> = { 'needs-repair': 0, 'manual-review': 1, 'matches-contract': 2 };

function RepairPanel({ snapshot, close }: { snapshot: RepairRequest; close: () => void }) {
  const [result, setResult] = useState<RepairResult | null>(null);
  const [running, setRunning] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [expiresAfter, setExpiresAfter] = useState<number | null>(null);

  useEffect(() => {
    if (expiresAfter === null) return;
    let timer: ReturnType<typeof setTimeout>;
    function waitForExpiry(remaining: number) {
      if (remaining <= 0) {
        setResult({ status: 'blocked', code: 'STALE_SNAPSHOT' });
        setShowExport(false);
        return;
      }
      const start = performance.now();
      timer = setTimeout(() => waitForExpiry(remaining - (performance.now() - start)), Math.min(remaining, 2 ** 31 - 1));
    }
    waitForExpiry(expiresAfter);
    return () => clearTimeout(timer);
  }, [expiresAfter]);

  async function prepare(exportRequested: boolean) {
    setRunning(true);
    setShowExport(false);
    setExpiresAfter(null);
    setResult(null);
    const start = performance.now();
    try {
      const latest = await call<RepairResult>('prepareRepair', snapshot);
      if (latest.status === 'ready') {
        const { nextExceptionExpiry, checkedAt } = latest.envelope;
        if (nextExceptionExpiry) {
          const remaining = Date.parse(nextExceptionExpiry) - Date.parse(checkedAt) - (performance.now() - start);
          if (remaining <= 0) {
            setResult({ status: 'blocked', code: 'STALE_SNAPSHOT' });
            return;
          }
          setExpiresAfter(remaining);
        }
        setShowExport(exportRequested);
      }
      setResult(latest);
    } catch {
      setResult({ status: 'blocked', code: 'SOURCE_UNVERIFIED' });
    } finally {
      setRunning(false);
    }
  }

  return <Stack space="space.100">
    <Heading as="h2">Repair review: {snapshot.branch}</Heading>
    <Text>This preview shows repository values. Monicker never writes to Bitbucket.</Text>
    <Inline space="space.100" shouldWrap>
      {result === null && <Button appearance="primary" onClick={() => prepare(false)} isDisabled={running}>
        {running ? 'Rechecking Bitbucket…' : 'Show guarded preview'}
      </Button>}
      <Button onClick={close}>Close repair review</Button>
    </Inline>
    {result?.status === 'blocked' && <SectionMessage title="Repair not available" appearance="warning">
      <Text>{result.code === 'STALE_SNAPSHOT' ? 'A ref or active exception changed. Scan branches again before reviewing a repair.'
        : 'The latest branch or policy could not support a repair. Scan again and inspect the latest evidence.'} <Code>{result.code}</Code></Text>
      {result.problem && <ProblemText problem={result.problem} />}
    </SectionMessage>}
    {result?.status === 'ready' && <>
      <Text>Path: <Code>{result.envelope.path}</Code></Text>
      <Text>Policy commit: <Code>{result.envelope.policySha}</Code></Text>
      <Text>Fix commit: <Code>{result.envelope.fixSha}</Code></Text>
      <Text>Candidate commit: <Code>{result.envelope.candidateSha}</Code></Text>
      <Text>Checked: <Code>{result.envelope.checkedAt}</Code></Text>
      {result.envelope.nextExceptionExpiry && <Text>Next relevant exception expiry: <Code>{result.envelope.nextExceptionExpiry}</Code></Text>}
      {result.changes.map(change => <Text key={change.pointer}><Code>{change.pointer}</Code>: <Code>{valueText(change.before)}</Code> → <Code>{valueText(change.after)}</Code></Text>)}
      <SectionMessage title="Review only" appearance="information">
        <Text>Patch tests guard the checked fields, not Git refs. Copied JSON is historical and cannot be revoked. Rescan before using it on a different or newer checkout.</Text>
      </SectionMessage>
      {!showExport && <Button onClick={() => prepare(true)}>Recheck and show review JSON</Button>}
      {showExport && <><Text>Copy this envelope only if it is safe to share the repository values.</Text>
        <CodeBlock language="json" text={JSON.stringify(result.envelope, null, 2)} shouldWrapLongLines />
      </>}
    </>}
  </Stack>;
}

function App() {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState(false);
  const [showValues, setShowValues] = useState(false);
  const [repair, setRepair] = useState<RepairRequest | null>(null);

  async function scan(values: boolean) {
    setRunning(true);
    setResult(null);
    setRepair(null);
    setError(false);
    setShowValues(values);
    try { setResult(await call<ScanResult>('scan', { showValues: values })); }
    catch { setError(true); }
    finally { setRunning(false); }
  }

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h1">Monicker</Heading>
        <Text>Check one configuration fix against the release branches named in this repository’s policy.</Text>
        <Inline space="space.100" shouldWrap>
          <Button appearance="primary" isDisabled={running} onClick={() => scan(false)}>{running ? 'Reading Bitbucket…' : 'Scan branches'}</Button>
          {result && !result.problem && <Button isDisabled={running} onClick={() => scan(!showValues)}>
            {showValues ? 'Rescan without values' : 'Rescan with field values'}
          </Button>}
        </Inline>
        <Text>Field values come from the repository. Only show them when it is safe to display repo data.</Text>
      </Stack>
      {error && <SectionMessage appearance="error" title="Scan incomplete"><Text>Confirm your Bitbucket permissions and retry. No previous result is shown.</Text></SectionMessage>}
      {result && <>
        <ContractHeader header={result.header} checkedAt={result.checkedAt} />
        {result.problem ? <SectionMessage appearance="warning" title="Contract not verified"><ProblemText problem={result.problem} />
          {!result.branches.length && <Text>Configure a valid <Code>{POLICY_PATH}</Code> on the repository’s default branch.</Text>}
        </SectionMessage> : <Text>{result.branches.filter(branch => branch.status === 'needs-repair').length} need repair · {result.branches.filter(branch => branch.status === 'manual-review').length} need manual review · {result.branches.filter(branch => branch.status === 'matches-contract').length} match the contract</Text>}
        <DecisionMatrix branches={result.branches} />
        {[...result.branches].sort((left, right) => priority[left.status] - priority[right.status]).map(branch =>
          <BranchDetail key={branch.branch} branch={branch} header={result.header} showValues={showValues}
            repair={repair} openRepair={setRepair} closeRepair={() => setRepair(null)} />)}
        <Text>Results describe the selected source file at pinned commits, not runtime behavior or release approval.</Text>
      </>}
    </Stack>
  );
}

ForgeReconciler.render(<App />);
