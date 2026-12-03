# Monicker

Monicker is a read-only Bitbucket Cloud app for checking whether a release branch's JSON configuration matches a versioned policy for a particular fix.

The repository page scans the default branch's policy, derives the fix from two immutable file snapshots, and compares every governed branch. No live deployment or sharing link has been verified yet.

## Local checks

Use the Node version in `.nvmrc`. The scaffold is adapted from Atlassian's official `bitbucket-repository-main-menu-page-ui-kit` template; it uses Forge UI Kit, the Node 24 runtime, and one resolver. The only product scope is `read:repository:bitbucket`.

```sh
npm ci
npm run typecheck
npm test
```

## Forge setup

Only run this in authorized shared Bitbucket Cloud workspaces with administrators' consent. You need a Forge developer login, a workspace admin for installation, a separate maintainer with private repository read access, and a second workspace admin to verify external sharing. Confirm Codegeist eligibility separately before treating this as a submission.

From the Monicker checkout, run `npm exec --yes --package=@forge/cli@16.0.0 -- forge <command>` for the Forge commands below. Use [Forge onboarding](https://developer.atlassian.com/platform/forge/build-a-hello-world-app-in-bitbucket/) if you need an account or workspace setup walkthrough.

1. Set your Forge analytics preference, then run `forge login` and `forge whoami`. Use Forge's own login flow; do not store credentials in the repository.
2. Run `forge register` for a new app the first time. The checked-in `manifest.yml` intentionally omits `app.id` until registration. Do not register another app if resuming an existing test app.
3. Run `forge lint`, `forge deploy`, and `forge install` for the development environment and the authorized Bitbucket workspace. Do not bypass lint errors.
4. Commit `.monicker/policy.json` to the repository's default branch. It names a single-parent `fixCommit` by full SHA, `configPath` (one tracked non-secret JSON file), one to three exact `branches`, and an `exceptions` array under `schemaVersion: 1`.
5. As the regular maintainer, grant Forge permission if prompted, open the private repository, select **Apps → Monicker**, and choose **Scan branches**. Verify the proposed lanes against the fixture’s actual SHAs.
6. With the admin's cooperation, revoke the maintainer's private-repository access and retry (including from an already-open page, if possible). The app must not return a verified result or fixture content. Restore access after the check.
7. Verify slash-containing refs and a candidate that exceeds 64 KiB. `STREAM_UNAVAILABLE` is a blocker, not a reason to use an unbounded body read. The local stream tests do not establish what Forge's transport buffers.
8. Deploy the **unlicensed** app to production and follow [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/) to enable external sharing. Have an admin outside the app's developer team use the link in a separate shared workspace and repeat the maintainer check. Keep the test link separate from any Marketplace submission.

Record the Git revision, deploy version, redacted installation references, and expected versus actual results for both workspaces. Do not record secrets or private repository contents. A local test or anonymous REST response does not verify the live deployment.
