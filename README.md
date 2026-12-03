# Monicker

Monicker checks whether a specific configuration fix is present on the release branches named in a Bitbucket Cloud repository’s policy. It distinguishes a missing fix from an intentional, time-limited difference. Every scan shows the exact policy, fix, and candidate Git revisions it used.

Monicker never writes to Bitbucket. A result covers one selected JSON file at pinned commits, not runtime behavior, approval, or whether tests ran.

## Local verification

Use Node `24.23.0` (`.nvmrc`), Git, and `jq 1.8.1`. Then run:

```sh
npm ci
npm run typecheck
npm test
```

Tests cover strict policy and JSON parsing, bounded or denied reads, branch-specific decisions, stale repairs, and a full replay using real synthetic Git commits. The hosted Forge integration requires a separate authenticated check.

## Install on Bitbucket Cloud

Use an authorized shared workspace with an admin for installation and a separate regular maintainer who can read the private repo. There is no shared install link published yet. The app uses UI Kit, Forge’s Node 24 runtime, and only `read:repository:bitbucket`; everyday scans run as the viewer.

1. From this checkout, use `npm exec --yes --package=@forge/cli@16.0.0 -- forge <command>` for the Forge commands below. Follow [Forge onboarding](https://developer.atlassian.com/platform/forge/build-a-hello-world-app-in-bitbucket/), set your analytics preference, then run `forge login` and `forge whoami`.
2. Run `forge register` for a new app, or use your existing registration. The committed `manifest.yml` intentionally omits the account-specific `app.id`. Do not commit credentials.
3. Run `forge lint`, `forge deploy`, and `forge install` for the development environment and the authorized Bitbucket workspace.
4. Open the private repository as the maintainer, grant access if prompted, and choose **Apps → Monicker → Scan branches**.
5. To verify a shared install, deploy the unlicensed app to production, follow [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/), and have an independent admin install the link in a second shared workspace. Repeat the maintainer scan there.

## Try the synthetic fixture

From the app checkout, with a configured Git identity, create a disposable Git repository at a path that does not exist yet. Push `main`, `release/current`, `release/legacy`, and `release/stable` to a **new private Bitbucket repo**, and ensure its default branch is `main`. Do not use customer data.

```sh
npm run fixture -- /tmp/monicker-billing
git -C /tmp/monicker-billing show main:.monicker/policy.json
npm run baseline -- /tmp/monicker-billing main release/current
```

The generated exception is active for seven days by default; pass a second argument in `YYYY-MM-DDTHH:mm:ss.sssZ` format to choose a different cutoff. Scan before expiry to reproduce these three decisions:

| Branch | Decision | Expected action |
| --- | --- | --- |
| `release/current` | Needs repair | Review changing `/refund/scale` from `0` to `2`. |
| `release/legacy` | Matches contract | Leave the identical `0` alone while the Billing exception is active. |
| `release/stable` | Manual review | Inspect the missing live config path. An archived copy is not evidence that the live path matches. |

Select **Review repair** and **Show guarded preview** for `release/current`. **Recheck and show review JSON** runs a fresh server check before exposing its export. It contains RFC 6902 tests for all checked pointers followed by replacements only for known old values. It is a review artifact, not a Git lock or an apply command.

Using your usual Bitbucket review workflow, set only `refund.scale` to `2` on `release/current` and land the commit. Rescan and verify **Matches contract** at the newly committed SHA. Trying to export from the old scan should instead return `STALE_SNAPSHOT`. To reset a dedicated fixture, revert that repair commit on `release/current`, or seed a new private fixture; do not force-push a shared repo.

## Author a policy

Commit `.monicker/policy.json` on the default branch. Use `schemaVersion: 1`, `fixCommit` (the full SHA of a single-parent commit), `configPath` (one existing non-secret `.json` file), `branches` (one to three exact, non-default branch names), and `exceptions` (an array, empty if none). An exception needs the exact `branch`, RFC 6901 `pointer`, typed `expectedValue`, `owner`, `reason`, and UTC `expiresAt` with milliseconds. Expiry restores the fix’s expected value; an active exception expects its specific alternate value, not any difference.

Monicker supports up to 20 same-type scalar replacements at existing object paths. JSON inputs are limited to 64 KiB and 16 levels; pointers are limited to 2 KiB. Adds/removes, array changes, unsafe numbers and ambiguous JSON stop verification. Use **Rescan with field values** only when it is safe to display repository values. Monicker does not authenticate policy owners or infer approval.

## Verify a hosted installation

- Record the app revision and version, pinned fixture SHAs, and results in both workspaces. Verify slash-containing refs and a maintainer scan without admin privileges.
- With the admin’s consent, temporarily revoke the maintainer’s repo access and retry. No verified result or repo values should come back. Restore access afterward.
- On a disposable fixture, add a candidate JSON file larger than 64 KiB. Its branch must report `JSON_TOO_LARGE` without downloading the blob. Monicker checks file identity and size at the pinned SHA first and bounds streamed bytes independently. `STREAM_UNAVAILABLE` means Forge did not expose a bounded body stream and the scan failed closed. The local tests do not establish what the hosted transport buffers.
- For a fair comparison, run `npm run baseline -- <prepared-clone> <default-branch> [review-branch]` against the same policy, exact SHAs and expected actions. The comparator uses Git for evidence and `jq` for decisions and review guards. Compare wrong actions and time to a correct action on the fixture and at least two consented real cases before making performance claims.
