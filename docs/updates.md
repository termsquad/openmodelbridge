# Updating OpenModelBridge

[OpenModelBridge on npm](https://www.npmjs.com/package/openmodelbridge) uses a single distribution tag, `latest`. New releases use three-part SemVer such as `0.2.0`. Install with `npx openmodelbridge setup` on a [supported Linux account](guide.md#requirements).

## Updating an existing installation

1. Finish active work, close all Claude Code and Codex sessions, and complete any pending removal.
2. Run `omb update` in an independent terminal. Review the installed and proposed versions. Press `y` to confirm or Enter to decline.
3. Reopen your assistants after confirmation. A successful update preserves the profiles, history, settings, provider connections, model selections and credentials. Encrypted credentials stay in their selected store. An unlocked gateway transfers its master key directly between protected helpers.

The public versions `0.1.0-experimental.9`, `0.1.0-experimental.10` and `0.2.0-beta.1` can update directly to `0.2.0` using the installed `omb update`. The update retains existing assistants. If you only configured Claude Code, run `npx openmodelbridge setup` after updating to add Codex.

The updater checks `latest` immediately and accepts only a newer stable release. Repeating setup with a different version stops before replacing the launcher. For an incompatible private build from before experimental.9, use its original archive for removal. Never delete an unresolved profile to force an upgrade.

For a stopped 0.2.0 gateway that cannot start, use `npx openmodelbridge@latest update` once the protected release is available. The recovery command requires the gateway and session locks, checks the registry and validates the candidate. It retains the old identity files through the new gateway's authenticated startup and records the settings migration for retry. A stopped gateway has already lost any keys that existed only in RAM. Existing plaintext keyring items remain pending until protected access is available. See the [key storage guide](guide.md#key-storage).

## Local identities

The protected broker generates a fresh service, control and inference identity on each gateway start. It keeps the private keys in locked memory. Public certificates and private Unix socket paths live under the active `identity` link. The control socket requires its own client certificate. The bootstrap checks the caller's account, installed executable and role before handing the matching identity to a protected client.

Certificates last one year. After 335 days the gateway attempts an idle renewal, retrying hourly when sessions are active or renewal fails. A restart regenerates all three identities. An update or renewal prepares a separate generation and validates it through the authenticated control path. A failed activation restores the previous link and keeps the original broker and unlock state. Existing sessions may need to reopen after a gateway crash. A new gateway cannot recover a lost in-memory master key without the passphrase.

## Recovering after a Claude Code change

Starting with 0.2.3, a new assistant release can pass compatibility checks without an OpenModelBridge upgrade. The Claude launcher checks the original executable and its banner on every launch. Changes to path, device, inode, change time, size or version trigger fresh option checks, a network-isolated mandatory sandbox refusal test and offline plugin validation. Resume uses the same launcher. Codex rechecks the local app-server, effective workspace permissions and managed hooks every time.

Use `omb update` for bridge upgrades. Protocol 2 retains its original Claude metadata value for older gateways. This value identifies the update contract. Local assistant compatibility is checked independently. If a pre-0.2.3 launcher requests an exact version that has since changed, use `npx openmodelbridge@latest update` once the compatible release is available. Preserve the existing profile if verification fails.

## Plugin and hook updates

`omb update` updates the bundled plugin with the runtime. The launcher passes the plugin directory inside the active runtime to the original Claude Code process with [`--plugin-dir`](https://code.claude.com/docs/en/cli-reference). Claude loads that directory in place for the session. The updater does not edit Claude's plugin cache or settings. An organization that blocks session plugins or locks the plugin name is outside this setup. OpenModelBridge never overrides managed policy.

The package can change the OpenModelBridge plugin manifest, `hooks/hooks.json`, `hooks/register.js` and JavaScript helpers directly under `hooks/`. Claude Code 2.1.354 accepts one hooks entry point. This update contract keeps `./register.js` as that entry and supports [static relative imports](https://code.claude.com/docs/en/plugins/mods/create) for additional functionality. Registration keeps the existing CLI and Node placeholders. The installer binds them to permanent local paths. The profile's SessionStart and model-switch hook commands still point at the stable CLI path, so their handler code updates with the CLI. Changing the list of profile events, permissions or sandbox rules requires a separate migration.

Before activation the installed updater checks the new files against the package's SHA-256 plugin fingerprint. It checks the plugin identity, module paths and required entry point. The original CLI runs [plugin validation](https://code.claude.com/docs/en/plugins/manifest-reference) and an [offline mod test](https://code.claude.com/docs/en/plugins/mods/create#test-the-mod) with a temporary home and empty configuration. Both slash commands must answer invalid arguments with display-only replies. Validation needs no login, inference or provider key. A temporary profile separates configuration. The npm publisher and its code must still be trusted.

A failed candidate leaves the active tree untouched. The gateway exchanges the entire runtime directory, including the plugin, in one operation. The final health check can reverse that exchange before committing. Reopen Claude to load the new commands. Run [the upgrade tests](../qa/update.py) in a remote sandbox with `bash qa/run.sh update`. The [migration fixture](../qa/migration.py) uses the original public package, a signed-out synthetic account and an isolated HTTPS registry. Run `bash qa/run.sh migration VERSION` in a fresh guest for each source version.

The packaged CLI includes [npm-shrinkwrap.json](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) generated from the repository lockfile without development dependencies. Keep the lockfile current and review dependency changes before packaging. The updater does not run npm install inside the active runtime.

## Detection and privacy

The existing Go gateway checks the public npm dist-tag at `https://registry.npmjs.org/openmodelbridge/latest` on use. A six-hour timer continues while a launcher session holds a shared lock. After the last session closes, the timer stops at its next check. A later catalog or inference request checks the cache again. No additional service runs. The shared cache in `~/.local/share/openmodelbridge/updates.json` stores the check time, installed version and any newer stable version. Automatic failures also consume a six-hour interval. An explicit update request bypasses this interval.

SemVer comparison uses Go's x/mod library. The status command reads the local file and preserves the existing metrics. It never waits on the registry. A failed or expired lookup hides the notice. Disabling the status line hides the notice without disabling providers. No model request is needed. The registry sees ordinary public HTTPS requests for the package, including the network address. No provider credentials, conversation data, project names or local session IDs are attached.

## Safety and rollback

- Installation uses the same account and paths as setup. On Linux, util-linux `flock -F` replaces itself with the original Claude Code executable and holds a shared lock for the session. Codex passes the same open lock descriptors to its terminal supervisor, terminal and observer. A resumed conversation also holds its own exclusive lock. The gateway checks for conflicting locks before downloading and takes the exclusive lock again before binding the plugin and activating the runtime. It rejects active requests, another update, pending registration or pending removal. A simultaneous new launch during activation may need to be retried.
- The interactive CLI rejects non-terminal input, extra arguments and Claude tool environments. The existing tool sandbox protects the application directory, the control certificate and the local socket. Only the authenticated control plane can initiate an upgrade. The model-facing identity cannot perform control operations. A trusted terminal, account, OS and npm publisher remain necessary.
- The gateway accepts the exact npm tarball URL for the confirmed version, rejects redirects, bounds downloads and verifies SHA-512 against the registry metadata. This protects transfer integrity. It cannot protect against a compromised publisher or registry. The updater extracts regular runtime files from a fixed directory without invoking npm lifecycle scripts. It checks package identity, repository, version, OS, CPU, protocol, Claude compatibility metadata, Node compatibility and plugin fingerprint. An incompatible platform or runtime contract still needs a separately reviewed migration. The existing launcher links remain in place.
- The replacement inherits the listener and gateway lock. The two protected helpers use an anonymous socket to transfer the unlocked master key after the receiver has locked its memory. The replacement verifies saved entries before announcing readiness. The updater never copies them into the package or state file. Claude Code and Codex manage their own logins. The new gateway loads the existing state and TLS configuration before signaling readiness.
- The updater imports the candidate launcher, management command and retirement module, and runs the CLI help path. Missing runtime dependencies stop activation before key transfer. The uninstall SDK is supplied by the npm package.
- Linux `renameat2(RENAME_EXCHANGE)` swaps only the runtime directory on the same filesystem. During the exchange, the parent pauses accepts and holds the state lock. The replacement accepts only an authenticated health probe until commit. The parent checks the permanent CLI version, the child PID and version over mTLS, and a final pipe acknowledgement. On failure it stops the candidate, reverses the exchange and resumes the original gateway with its original identities and unlock state. A filesystem without atomic exchange support cannot activate an update.
- Killing the interactive updater during download cancels the request. If the terminal disconnects near commit, run `omb update` again to see the installed version. After a gateway or system restart, run `omb unlock` once to recover your saved connections. No recovery path writes plaintext keys. The session registry, profile, history, status preferences, credentials and authorization rules are outside the exchanged directory.

## Publishing with GitHub Actions and OIDC

The [release workflow](../.github/workflows/release.yml) only responds to a published GitHub Release in `termsquad/openmodelbridge`. Its first job requires the repository variable `OPENMODELBRIDGE_PUBLISH` to equal `true`. CI and the private archive command retain the publication guard.

Before each release, verify the settings on both services.

1. Confirm that the proposed version is unused on npm and verify the reviewed release commit on the supported Linux account.
2. Protect release tags and create a GitHub environment named `npm` with required reviewers and tag restrictions. Configure [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, organization `termsquad`, repository `openmodelbridge`, workflow filename `release.yml`, environment `npm`, and direct publish permission. Removing obsolete tags also requires npm dist-tag permission. Do not configure a permanent token.
3. Match the package version and lockfile. Use canonical SemVer without suffixes or build metadata. Publish a normal GitHub Release with the exact tag, for example `v0.2.0`. The workflow rejects prereleases and mismatched tags.
4. After approval, verify the variable and publish the matching [GitHub Release](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release). The workflow runs CI, builds the Linux x64 archive and installs it. Only the staging manifest drops the private flag. The protected job verifies the checksum and publishes to `latest` with provenance on a GitHub-hosted runner using Node 24 and npm 11.5.1 or later. Only this job receives `id-token: write`.
5. The workflow compares the public npm archive to the verified artifact before removing obsolete tags. Check the provenance and confirm that `latest` is the sole dist-tag. Historical versions remain available by exact version.
