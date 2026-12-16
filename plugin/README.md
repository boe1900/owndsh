# OwnDsh Harness Plugin Workspace

Run the workspace gate with:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm run pack:platform-client
pnpm run smoke:platform-client
pnpm run pack:bundle
pnpm run accept:t11-model
```

`pnpm run accept:t07-browser` starts a controlled loopback platform and a
temporary real Harness profile for the full-screen setup/login/expiry/revocation
acceptance; stop it with SIGINT so it can verify upstream cleanliness and remove
its temporary `DSH_HOME`.
`pnpm run accept:t11-model` is fully automatic: it installs the tgz into a
temporary Harness `web` profile, logs in through PKCE, drives the real `ctx.llm`
runtime, verifies dynamic models and stable failures, scans local files for the
platform Token/provider keys, and confirms the sibling checkout remains clean.

## Embedded hosts

The same bundle runs on desktop and mobile. An embedded host can provide the
[`OwnDshHost` service](packages/platform-client/src/host.ts) through Cordis
before the bundle starts. Declare `inject: [owndshHost]` on the `owndsh`
entry in that host's profile. Keep these capabilities out of user settings.

- `openBrowser` hands an authorization URL to the system browser. With no
  `redirect`, the plugin receives the response on its loopback listener.
- Android registers its callback before opening the browser. The host signals
  readiness only after publication, honors cancellation and the deadline, and
  returns the original URI. The plugin validates that URI and state, owns PKCE
  and exchanges the authorization code.
- `publishExclusive` atomically publishes a file without replacing an existing
  target. On `EEXIST` the plugin reads the existing installation identity.
- `supportsSubprocess: false` selects the WebRTC worker for both ends of a
  remote workspace. The plugin manages direct connections and relay recovery.

Without this service, the plugin uses its default browser, loopback and file
operations and selects a peer implementation for the current runtime.
