# Monicker

Monicker is a read-only Bitbucket Cloud app for checking whether a release branch's JSON configuration matches a versioned policy for a particular fix.

**Current milestone: platform check only.** The repository page tests authenticated reads from a synthetic fixture. It does not evaluate policy or generate repairs. No live deployment or sharing link has been verified yet.

## Local checks

Use the Node version in `.nvmrc`. The scaffold is adapted from Atlassian's official `bitbucket-repository-main-menu-page-ui-kit` template; it uses Forge UI Kit, the Node 24 runtime, and one resolver. The only product scope is `read:repository:bitbucket`.

```sh
npm ci
npm run typecheck
npm test
```

## Live platform gate

Only run this in authorized shared Bitbucket Cloud workspaces with administrators' consent. You need a Forge developer login, a workspace admin for installation, a separate maintainer with private repository read access, and a second workspace admin to verify external sharing. Confirm Codegeist eligibility separately before treating this as a submission.

### Prepare a private fixture

In a **new, empty** directory, create the following synthetic history with your own configured Git identity. Push the `main` and `release/platform-smoke` branches to a new private repository in the test workspace using your normal Bitbucket login. Do not reuse a customer repository or put credentials in fixture files.

```sh
git init -b main
git commit --allow-empty -m 'Initialize platform fixture'
git switch -c release/platform-smoke
mkdir monicker-platform
printf '%s\n' '{"monickerPlatformFixture":true}' > monicker-platform/small.json
node -e 'process.stdout.write(JSON.stringify({padding: "x".repeat(70 * 1024)}) + "\n")' \
  > monicker-platform/oversize.json
git add monicker-platform
git commit -m 'Add bounded-read fixtures'
git rev-parse HEAD
```

### Register and install the probe

From the Monicker checkout, run `npm exec --yes --package=@forge/cli@16.0.0 -- forge <command>` for the Forge commands below. Use [Forge onboarding](https://developer.atlassian.com/platform/forge/build-a-hello-world-app-in-bitbucket/) if you need an account or workspace setup walkthrough.

1. Set your Forge analytics preference, then run `forge login` and `forge whoami`. Use Forge's own login flow; do not store credentials in the repository.
2. Run `forge register` for a new app the first time. The checked-in `manifest.yml` intentionally omits `app.id` until registration. Do not register another app if resuming an existing test app.
3. Run `forge lint`, `forge deploy`, and `forge install` for the development environment and the authorized Bitbucket workspace. Do not bypass lint errors.
4. As the regular maintainer, grant Forge permission if prompted, open the private repository, select **Apps → Monicker**, and run **Check fixture**. Verify the result shows 33 bytes, confirms rejection of the oversized file, and displays the full SHA printed by the fixture setup. The resolver returns no raw file content.
5. With the admin's cooperation, revoke the maintainer's private-repository access and retry (including from an already-open page, if possible). The app must not return a verified result or fixture content. Capture the denied or hidden-page state. Restore access after the check.
6. With access restored, record the hosted test result for the slash-containing ref, UUID route parameters, and oversized stream. `STREAM_UNAVAILABLE` is a blocker, not a reason to use an unbounded body read. Confirm the hosted read stops after crossing the limit and does not exhaust the invocation budget. The local stream tests do not establish what Forge's transport buffers.
7. Deploy the **unlicensed** app to production and follow [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/) to enable external sharing. Have an admin outside the app's developer team use the link in a separate shared workspace, seed the same private fixture, and repeat the maintainer check. Keep the test link separate from any Marketplace submission.

Record the Git revision, deploy version, redacted installation references, and expected versus actual results for both workspaces. Do not record secrets or private repository contents. A local test or anonymous REST response does not verify the live deployment.
