import { useState } from 'react';
import ForgeReconciler, { Button, Heading, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { FIXTURE_BRANCH, type ProbeIssue, type ProbeResult } from '../probe.ts';

const messages: Record<ProbeIssue, string> = {
  INVALID_CONTEXT: 'Open Monicker from Apps in the authorized Bitbucket repository.',
  ACCESS_DENIED: 'Bitbucket denied access. Ask the workspace admin to verify your repository permissions.',
  NOT_FOUND: 'Bitbucket could not find the fixture or the current user cannot read it. Check the fixture branch and your access.',
  RETRY_LATER: 'Bitbucket is throttling requests. Wait briefly and run the check again.',
  UNEXPECTED_RESPONSE: 'Bitbucket returned an unexpected response. Check the fixture and app installation.',
  STREAM_UNAVAILABLE: 'Forge did not expose a readable response stream. The app did not read the body.',
  INVALID_UTF8: 'The fixture was not valid UTF-8. Recreate it using the setup instructions.',
  FILE_TOO_LARGE: 'The branch response or small fixture exceeded 64 KiB. Check the fixture.',
  FIXTURE_MISMATCH: 'The fixture did not match the expected files. Recreate it using the setup instructions.',
  TIMED_OUT: 'The check timed out. Try again before relying on any result.',
};

function App() {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);

  async function runCheck() {
    setRunning(true);
    setResult(null);
    try {
      const response = await invoke<ProbeResult>('probePlatform');
      setResult('body' in response ? response.body : response);
    } catch {
      setResult({ status: 'incomplete', issue: 'UNEXPECTED_RESPONSE' });
    } finally {
      setRunning(false);
    }
  }

  return (
    <Stack space="space.200">
      <Heading as="h1">Monicker platform check</Heading>
      <Text>Run this read-only check in the private test repository on {FIXTURE_BRANCH}. It does not evaluate release policy.</Text>
      <Button onClick={runCheck} isDisabled={running}>{running ? 'Checking fixture…' : 'Check fixture'}</Button>
      {result?.status === 'incomplete' && (
        <SectionMessage appearance="warning" title="Could not verify the fixture">
          <Text>{messages[result.issue]}</Text>
          <Text>Result: {result.issue}</Text>
        </SectionMessage>
      )}
      {result?.status === 'verified' && (
        <SectionMessage appearance="success" title="Fixture read verified">
          <Text>Read {result.bytes} bytes from the small JSON file and stopped the oversized read at the 64 KiB limit.</Text>
          <Text>Bitbucket commit: {result.sha}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
}

ForgeReconciler.render(<App />);
