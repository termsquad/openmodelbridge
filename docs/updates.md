# Updating OpenModelBridge

[OpenModelBridge is available on npm](https://www.npmjs.com/package/openmodelbridge). On December 28, 2026 both `latest` and `next` resolved to the Claude Code preview `0.1.0-experimental.9`. The [stable update validation](validation/updates/README.md) uses local packages and a simulated registry.

## Moving from experimental.9 to experimental.10

The installed experimental.9 gateway accepts only stable releases. Running a newer npx entry point cannot make it accept a prerelease. Repeating setup with a different version stops before replacing the launcher. Use the supported removal and setup sequence for this preview change.

1. Keep the candidate archive or verify that the exact new version is available on npm before removing anything. Finish active work, close all sessions and keep access to your provider keys.
2. From a clean directory, run `npx openmodelbridge@0.1.0-experimental.9 uninstall` for the public package. For a private build, use its original archive. Review outstanding conversations and follow the prompts. Stop if removal is pending. Removal retains the dedicated Claude profile and history and forgets provider connections.
3. Follow the [local archive instructions](../README.md#install-the-preview) for experimental.10, then run `npx openmodelbridge setup`. After publication you can target that preview directly with `npx openmodelbridge@0.1.0-experimental.10 setup`. Review the detected assistants and press Enter to accept both or use Space to change the selection.
4. Open a new terminal. Reconnect external providers once through `omb`. Use `codex login` for the new dedicated Codex profile.

Run `npm view openmodelbridge dist-tags --json --registry=https://registry.npmjs.org` to check the current tags. A prerelease published under `next` can leave `latest` pointing to an older version.

## User workflow

1. Install with `npx openmodelbridge setup`. Repeat it with the same package to add another assistant. Existing integrations, credentials and preferences stay in place. Use `setup claude` or `setup codex` to target one assistant.
2. When the status line shows `Update available: v0.2.0 · omb update`, finish active work and close Claude and Codex sessions with `/exit`.
3. Run `omb update` in a separate terminal. Review the installed and proposed versions. Only `y` confirms. Press Enter to decline. The installer never runs unattended.
4. If the command is unavailable on PATH, use `npx openmodelbridge@latest update` from a clean directory with the official npm registry. This invokes the same update protocol. It needs a functioning local gateway, its control identity and the existing installation. It cannot repair arbitrary file corruption.

Both commands check stable `latest` immediately. An equal or newer installed version keeps its files. The updater does not offer `next` builds or automatic downgrades. Check the original Claude Code version and the [preview requirements](../README.md#install-the-preview) if activation is blocked.

The update protocol requires a bundled plugin and the detected Claude Code version. Setup, update and uninstall refuse incompatible installation formats. Use the original package to remove an incompatible installation. Never delete an unresolved profile to force an upgrade.

**Private previews before experimental.9** lack the verified gateway handoff. Builds before experimental.8 also pin the former repository URL. Use the original archive for safe removal before installing the new preview. The repository check remains exact.

## Recovering after a Claude Code change

Both update commands can check for a release even when a recognized Claude Code version differs from the installed pin. The updater runs the recorded original executable with `--version` before the lookup and again after confirmation. It accepts only the expected three-number Claude Code banner. It sends this version to the local control endpoint. The registry never receives it.

The gateway requires both the candidate metadata and the compiled launcher policy to match the detected version. Other compatibility checks still apply. The updater never edits Claude Code. Every subsequent launch, including a resume, independently requires the pinned version. If no compatible release exists, keep the profile intact and wait. A synthetic banner in the [recovery test](validation/compatibility/README.md) exercises the transition without certifying a second real Claude version.

## Plugin and hook updates

Run `omb update` as usual. The recovery command follows the same path. There is no separate plugin update command. The launcher passes the plugin directory inside the active runtime to the original Claude Code process with [`--plugin-dir`](https://code.claude.com/docs/en/cli-reference). Claude loads that directory in place for the session. The updater does not edit Claude's plugin cache or settings. An organization that blocks session plugins or locks the plugin name is outside this setup. OpenModelBridge never overrides managed policy.

The package can change the OpenModelBridge plugin manifest, `hooks/hooks.json`, `hooks/register.js` and JavaScript helpers directly under `hooks/`. Claude Code 2.1.354 accepts one hooks entry point. This update contract keeps `./register.js` as that entry and supports [static relative imports](https://code.claude.com/docs/en/plugins/mods/create) for additional functionality. Registration keeps the existing CLI and Node placeholders. The installer binds them to permanent local paths. The profile's SessionStart and model-switch hook commands still point at the stable CLI path, so their handler code updates with the CLI. Changing the list of profile events, permissions or sandbox rules requires a separate migration.

Before activation the installed updater checks the new files against the package's SHA-256 plugin fingerprint. It checks the plugin identity, module paths and required entry point. The original CLI runs [plugin validation](https://code.claude.com/docs/en/plugins/manifest-reference) and an [offline mod test](https://code.claude.com/docs/en/plugins/mods/create#test-the-mod) with a temporary home and empty configuration. Both slash commands must answer invalid arguments with display-only replies. Validation needs no login, inference or provider key. A temporary profile separates configuration. The npm publisher and its code must still be trusted.

A failed candidate leaves the active tree untouched. The gateway exchanges the entire runtime directory, including the plugin, in one operation. The final health check can reverse that exchange before committing. Reopen Claude to load the new commands. Run [the upgrade tests](../qa/update.py) in a remote sandbox with `bash qa/run.sh update`.

The packaged CLI includes [npm-shrinkwrap.json](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) generated from the repository lockfile without development dependencies. Keep the lockfile current and review dependency changes before packaging. The updater does not run npm install inside the active runtime.

## Detection and privacy

The existing Go gateway checks the public npm dist-tag at `https://registry.npmjs.org/openmodelbridge/latest` on use. A six-hour timer continues while a launcher session holds a shared lock. After the last session closes, the timer stops at its next check. A later catalog or inference request checks the cache again. No additional service runs. The shared cache in `~/.local/share/openmodelbridge/updates.json` stores the check time, installed version and any newer stable version. Automatic failures also consume a six-hour interval. An explicit update request bypasses this interval.

SemVer comparison uses Go's x/mod library. The status command reads the local file and preserves the existing metrics. It never waits on the registry. A failed or expired lookup hides the notice. Disabling the status line hides the notice without disabling providers. No model request is needed. The registry sees ordinary public HTTPS requests for the package, including the network address. No provider credentials, conversation data, project names or local session IDs are attached.

## Safety and rollback

- Installation uses the same account and paths as setup. On Linux, util-linux `flock -F` replaces itself with the original Claude Code executable and holds a shared lock for the session. Codex passes the same open lock descriptors to its terminal supervisor, terminal and observer. A resumed conversation also holds its own exclusive lock. The gateway checks for conflicting locks before downloading and takes the exclusive lock again before binding the plugin and activating the runtime. It rejects active requests, another update, pending registration or pending removal. A simultaneous new launch during activation may need to be retried.
- The interactive CLI rejects non-terminal input, extra arguments and Claude tool environments. The existing tool sandbox protects the application directory, the control certificate and the local socket. Only the authenticated control plane can initiate an upgrade. The model-facing identity cannot perform control operations. A trusted terminal, account, OS and npm publisher remain necessary.
- The gateway accepts the exact npm tarball URL for the confirmed version, rejects redirects, bounds downloads and verifies SHA-512 against the registry metadata. This protects transfer integrity. It cannot protect against a compromised publisher or registry. The updater extracts regular runtime files from a fixed directory without invoking npm lifecycle scripts. It checks package identity, repository, version, OS, CPU, protocol, Claude version, Node compatibility and plugin fingerprint. An incompatible platform or runtime contract still needs a separately reviewed migration. The existing launcher links remain in place.
- The short-lived replacement process inherits the existing loopback listener and gateway lock. The old gateway transfers external RAM-only keys through an anonymous pipe. The replacement looks up persistent provider credentials directly in the Linux keyring when needed. The updater never copies them into the package or state file. Claude Code and Codex manage their own logins. The new gateway loads the existing state and TLS configuration before signaling readiness.
- The updater imports the candidate launcher, management command and retirement module, and runs the CLI help path. Missing runtime dependencies stop activation before key transfer. The uninstall SDK is supplied by the npm package.
- Linux `renameat2(RENAME_EXCHANGE)` swaps only the runtime directory on the same filesystem. During the exchange, the parent pauses accepts and holds the state lock. The replacement accepts only an authenticated health probe until commit. The parent checks the permanent CLI version, the child PID and version over mTLS, and a final pipe acknowledgement. On failure it stops the candidate, reverses the exchange and resumes the original gateway with its RAM keys. A filesystem without atomic exchange support cannot activate an update.
- Killing the interactive updater during download cancels the request. If the terminal disconnects near commit, run `omb update` again to see the installed version. Loss of the gateway itself, a system crash or power failure can still lose RAM-only keys. Reconnect with `omb` after such a restart. No recovery path writes plaintext keys. The session registry, profile, history, status preferences, credentials and authorization rules are outside the exchanged directory.

## Publishing with GitHub Actions and OIDC

The [release workflow](../.github/workflows/release.yml) only responds to a published GitHub Release in `termsquad/openmodelbridge`. Its first job requires the repository variable `OPENMODELBRIDGE_PUBLISH` to equal `true`. CI and the private archive command retain the publication guard.

Before publishing experimental.10, verify the release settings on both services.

1. Confirm that `0.1.0-experimental.10` is unused and verify the reviewed release commit on the supported Linux account.
2. Protect release tags and create a GitHub environment named `npm` with required reviewers and tag restrictions. Configure [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, organization `termsquad`, repository `openmodelbridge`, workflow filename `release.yml`, environment `npm`, and direct publish permission. Do not configure a permanent token.
3. Review the package version and matching lockfile. Use canonical SemVer without build metadata. A stable tag such as `v0.2.0` must be a normal release. A prerelease tag such as `v0.3.0-rc.1` must be marked as a prerelease. The workflow selects `latest` and `next` respectively. Tag or flag mismatches stop the build.
4. After approval, verify the variable and publish a [GitHub prerelease](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release) tagged `v0.1.0-experimental.10`. The workflow runs CI, builds the Linux x64 archive and installs it. Only the staging manifest drops the private flag. The protected job verifies the checksum and publishes to `next` with provenance on a GitHub-hosted runner using Node 24 and npm 11.5.1 or later. Only this job receives `id-token: write`.
5. Verify the registry integrity, provenance and both tags. Check both setup entry points from a clean Linux account before announcing the release.
