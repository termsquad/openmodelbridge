# Updating OpenCCModels

The npm package is unpublished. Do not fetch a package claiming this name until the project confirms npm ownership and announces a release. The following commands describe the public workflow. The [validation procedure](validation/updates/README.md) uses local packages and a simulated registry.

## User workflow

1. Install once with `npx openccmodels setup` and use `claude` normally.
2. When the status line shows `Update available: v0.2.0 · occ update`, finish active work and close Claude sessions with `/exit`.
3. Run `occ update` in a separate terminal. Review the installed and proposed versions. Only `y` confirms. Press Enter to decline. The installer never runs unattended.
4. If the command is unavailable on PATH, use `npx openccmodels@latest update` from a clean directory with the official npm registry. This invokes the same update protocol. It needs a functioning local gateway, its control identity and the existing installation. It cannot repair arbitrary file corruption.

Both commands check stable `latest` immediately. An equal or newer installed version keeps its files. The updater does not offer `next` builds or automatic downgrades. Check the original Claude Code version and the [preview requirements](../README.md#install-the-preview) if activation is blocked.

The first update-capable package is 0.1.0-experimental.2. The two older lab previews have no session locks or live credential handoff. They cannot be upgraded in place with these guarantees. Use their documented retirement procedure. Never delete an unresolved profile to force an upgrade.

## Recovering after a Claude Code change

Starting with experimental.3, both update commands can check for a release even when a recognized Claude Code version differs from the installed pin. The updater runs the recorded original executable with `--version` before the lookup and again after confirmation. It accepts only the expected three-number Claude Code banner. It sends this version to the local control endpoint. The registry never receives it.

The gateway requires both the candidate metadata and the compiled launcher policy to match the detected version. Other compatibility checks still apply. The updater never edits Claude Code. Every subsequent launch, including a resume, independently requires the pinned version. If no compatible release exists, keep the profile intact and wait. A synthetic banner in the [recovery test](validation/compatibility/README.md) exercises the transition without certifying a second real Claude version.

The experimental.2 gateway can only accept an update retaining its original Claude pin. Install a same-pin bridge before changing Claude if using that private preview. A newer npx client cannot bypass an older gateway's validation. There is no public bridge package yet.

## Plugin and hook updates

Starting with experimental.4, run `occ update` as usual. The recovery command follows the same path. There is no separate plugin update command. On fresh installations the launcher passes the plugin directory inside the active runtime to the original Claude Code process with [`--plugin-dir`](https://code.claude.com/docs/en/cli-reference). Claude loads that directory in place for the session. The updater does not edit Claude's plugin cache or settings. An organization that blocks session plugins or locks the plugin name is outside this setup. OpenCCModels never overrides managed policy.

The package can change the OpenCCModels plugin manifest, `hooks/hooks.json`, `hooks/register.js` and JavaScript helpers directly under `hooks/`. Claude Code 2.1.354 accepts one hooks entry point. This update contract keeps `./register.js` as that entry and supports [static relative imports](https://code.claude.com/docs/en/plugins/mods/create) for additional functionality. Registration keeps the existing CLI and Node placeholders. The installer binds them to permanent local paths. The profile's SessionStart and model-switch hook commands still point at the stable CLI path, so their handler code updates with the CLI. Changing the list of profile events, permissions or sandbox rules requires a separate migration.

Before activation the installed updater checks the new files against the package's SHA-256 plugin fingerprint. It checks the plugin identity, module paths and required entry point. The original CLI runs [plugin validation](https://code.claude.com/docs/en/plugins/manifest-reference) and an [offline mod test](https://code.claude.com/docs/en/plugins/mods/create#test-the-mod) with a temporary home and empty configuration. Both slash commands must answer invalid arguments with display-only replies. Validation needs no login, inference or provider key. A temporary profile separates configuration. The npm publisher and its code must still be trusted.

A failed candidate leaves the active tree untouched. The gateway exchanges the entire runtime directory, including the plugin, in one operation. The final health check can reverse that exchange before committing. Reopen Claude to load the new commands. See [the upgrade tests](validation/plugin-updates/README.md).

**Older installations.** The experimental.2 and experimental.3 gateways reject any changed fingerprint. For these installations the first compatible release must preserve the plugin bytes while delivering the new updater. Experimental.4 retains those bytes. The old gateway only stages flat runtime files, so the existing marketplace copy stays active for that bridge. The next full update supplies the bundled directory, which [takes precedence over the same-named marketplace copy](https://code.claude.com/docs/en/plugins/loading#name-conflicts). Uninstall removes the legacy registration through Claude's CLI. An older gateway that skips the bridge will reject a changed plugin even through npx. No bridge or other release is published yet.

The packaged CLI includes [npm-shrinkwrap.json](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) generated from the repository lockfile without development dependencies. Keep the lockfile current and review dependency changes before packaging. The updater does not run npm install inside the active runtime.

## Detection and privacy

The existing Go gateway checks the public npm dist-tag at `https://registry.npmjs.org/openccmodels/latest` on use. A six-hour timer continues while a launcher session holds a shared lock. After the last session closes, the timer stops at its next check. A later catalog or inference request checks the cache again. No additional service runs. The shared cache in `~/.local/share/openccmodels/updates.json` stores the check time, installed version and any newer stable version. Automatic failures also consume a six-hour interval. An explicit update request bypasses this interval.

SemVer comparison uses Go's x/mod library. The status command reads the local file and preserves the existing metrics. It never waits on the registry. A failed or expired lookup hides the notice. Disabling the status line hides the notice without disabling providers. No model request is needed. The registry sees ordinary public HTTPS requests for the package, including the network address. No provider credentials, conversation data, project names or local session IDs are attached.

## Safety and rollback

- Installation uses the same account and paths as setup. On Linux, util-linux `flock -F` replaces itself with the original Claude Code executable and holds a shared lock for the session. No resident wrapper is added. The gateway checks for a conflicting lock before downloading and takes the exclusive lock again for activation. It rejects active requests, another update or pending removal. A simultaneous new launch during activation may need to be retried.
- The interactive CLI rejects non-terminal input, extra arguments and Claude tool environments. The existing tool sandbox protects the application directory, the control certificate and the local socket. Only the authenticated control plane can initiate an upgrade. The model-facing identity cannot perform control operations. A trusted terminal, account, OS and npm publisher remain necessary.
- The gateway accepts the exact npm tarball URL for the confirmed version, rejects redirects, bounds downloads and verifies SHA-512 against the registry metadata. This protects transfer integrity. It cannot protect against a compromised publisher or registry. The updater extracts regular runtime files from a fixed directory without invoking npm lifecycle scripts. It checks package identity, repository, version, OS, CPU, protocol, Claude version, Node compatibility and plugin fingerprint. An incompatible platform or runtime contract still needs a separately reviewed migration. The existing launcher links remain in place.
- The short-lived replacement process inherits the existing loopback listener and gateway lock. The old gateway transfers external RAM-only keys through an anonymous pipe. No secret goes through the update response, disk, arguments or environment. Claude owns its own login. The new gateway loads the existing state and TLS configuration before signaling readiness.
- Linux `renameat2(RENAME_EXCHANGE)` swaps only the runtime directory on the same filesystem. The permanent package metadata points into this directory. The old process keeps serving until the replacement is ready. A final version check runs at the permanent path before commit. If it fails, the directories are exchanged back. The previous gateway and its keys stay in place on rejected updates. A filesystem without atomic exchange support cannot activate an update.
- Killing the interactive updater during download cancels the request. If the terminal disconnects near commit, run `occ update` again to see the installed version. Loss of the gateway itself, a system crash or power failure can still lose RAM-only keys. Reconnect with `occ` after such a restart. No recovery path writes plaintext keys. The session registry, profile, history, status preferences, credentials and authorization rules are outside the exchanged directory.

## Publishing remains disabled

The [release workflow](../.github/workflows/release.yml) only responds to a published GitHub Release in `termsquad/openccmodels`. Its first job requires the repository variable `OPENCCMODELS_PUBLISH` to equal `true`. Leave it unset until publication is explicitly authorized. CI and the private archive command retain the publication guard.

Before enabling publication, a maintainer must complete the following steps.

1. Confirm control of the unscoped npm name `openccmodels` and complete any initial package registration under separate authorization. Resolve the outstanding subscription and distribution review. Verify the protected release commit on the supported Linux account.
2. Protect release tags and create a GitHub environment named `npm` with required reviewers and tag restrictions. Configure [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, organization `termsquad`, repository `openccmodels`, workflow filename `release.yml`, environment `npm`, and direct publish permission. Do not configure a permanent token.
3. Review the package version and matching lockfile. Use canonical SemVer without build metadata. A stable tag such as `v0.2.0` must be a normal release. A prerelease tag such as `v0.3.0-rc.1` must be marked as a prerelease. The workflow selects `latest` and `next` respectively. Tag or flag mismatches stop the build.
4. Only after approval, enable the variable and publish a reviewed [GitHub Release](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release). The workflow never creates releases. CI runs the TypeScript, Go, race, security and routing checks first. A separate job builds the Linux x64 package and installs the exact release archive. Only that staging manifest drops the private flag. The final job verifies the artifact checksum and publishes with provenance on a GitHub-hosted runner using Node 24 and npm 11.5.1 or later. Only this job receives `id-token: write`. No package scripts run during publication.
