# Private npm archive validation

## Repository rename in experimental.8

The Linux x64 package test in TermSquad job `e9fe1d91-3d48-4c9b-b599-ed20da7febad` verified the installed homepage and Git URL for `termsquad/openmodelbridge`, setup, profile switching and removal. The private archive `openmodelbridge-0.1.0-experimental.8.tgz` has SHA-256 `642cca6cb48eb285d1cf5a658ec96d68729d6a24c249b7065068456329a10296`.

The simulated registry in job `dbfb6d0a-8309-47b1-978b-2e76ad033302` served an archive with a valid integrity digest and a different repository owner. The gateway refused it and preserved the running version, provider availability and profile. Updates with the canonical URL passed. Reproduce in separate disposable guests with `bash qa/run.sh package` and `bash qa/run.sh update`. See [preview compatibility](../../updates.md#user-workflow) for installations from before the rename.

## Claude integration switch in experimental.7

The Linux x64 preview used Claude Code 2.1.354 and synthetic accounts in disposable TermSquad guests. Run each case in a fresh guest with `bash qa/run.sh <case>`. No provider credentials or published npm package are required.

| Case | Remote job | Result |
| --- | --- | --- |
| `package` | `efdcf30a-cd7e-4f4e-9ede-96775e0221db` | Verified signed-out profile paths against the original executable, repeated toggles, setup while off, malformed state rejection, private terminal checks and removal while off. |
| `toggle` | `bdde7b01-1a12-4dcd-8581-9de137e6d6f7` | Opened three interactive sessions in on, off, on order. The middle session displayed the original status line and native picker, without the plugin argument or external entries. The provider menu and both mock providers returned. No inference reached a receiver. |
| `retirement` | `1de0b4fd-0d9a-4b23-99e3-73fe5492367d` | Pending migration stopped while off without changing the transcript. Explicit reactivation and consent allowed the next user turn and preserved prior history. |
| `update` | `4326437e-195a-469f-b8b2-23654e572b26` | The off preference survived a runtime and plugin update from the mock registry. Turning it back on loaded the new provider menu. |

SHA-256 for `openmodelbridge-0.1.0-experimental.7.tgz` is `ca6de32666598c9c1a404634a49fb0ac330ef2eb1ab08414de6939a1c86b467c`. Both modes retain the tool sandbox. The preference affects new launches only. The tests cover the supported configuration with an independent default profile and no manually installed duplicate plugin.

## Security update for experimental.1

Retire experimental.0. Its launcher pinned transport settings but relied on user settings alone for tool confinement. In remote job `2bf3a0b5-3629-44d7-9f73-e65aa1ffbd84` a permitted Bash fixture reported read access to both synthetic local identities and the separate profile settings under two conflicting project configurations. The test queried permissions only. It never read identity contents or established disclosure of a real API key.

The launcher now passes the existing sandbox policy and deny rules through `--settings`. In particular, setting `allowUnsandboxedCommands` to false at this scope triggers Claude Code's [project-entry restrictions](https://code.claude.com/docs/en/sandbox-admin-config#limit-how-a-repository-can-loosen-bash-sandboxing). Arrays can merge across sources. Simply passing an empty exclusion list would be insufficient. Caller-provided inline sandbox policy is refused. Project settings continue to load.

Job `e2d00952-d7aa-4321-b9e6-c3c3cea3ff3f` ran the [main fixture](../../../qa/interactive.py) on Linux with Claude Code 2.1.354 and local mock receivers. All 13 existing regressions and the routing check passed. The added cases ran the same permitted tool in each project. A supervisor checked the real application directory after the tool exited.

| Project conflict | Ordinary setting visible | Client, control and profile readable | Marker in tool view | Marker persisted in application directory |
| --- | --- | --- | --- | --- |
| Shared sandbox switches | Yes | No | Yes | No |
| Local exceptions and access lists | Yes | No | Yes | No |

This covers specific Bash settings on the pinned version. Host-capable hooks, unconfined plugins, arbitrary same-account processes and bypass modes remain outside the tested boundary. The original executable is trusted. The version check does not attest its contents or prevent a concurrent replacement between checking and execution.

The [package test](../../../qa/package.py) passed in job `2bcb77a4-c039-4948-8693-9e08512415e8`. A simulated update to 2.1.355 blocked launch, resume, continue, help and version. Restoring the validated binary allowed normal operation. Setup rejected a legacy installation without a version. Both offline installation and removal paths passed. The private file `openccmodels-0.1.0-experimental.1.tgz` was 2,662,808 bytes with SHA-256 `6802e9e12d7845a4096e488df3a35f870b397450840714648b24df7de701c309`.

The [CI workflow](../../../.github/workflows/ci.yml) builds the CLI and gateway, runs Node and Go regressions including the Go race detector, then installs and inspects a local archive. It needs no provider secrets or Claude installation. Interactive setup and Claude Code tool confinement remain separate remote sandbox tests. The [provider tests](../../../gateway/errors_test.go) check sanitized HTTP responses, a single dispatch and [retry hints](https://platform.claude.com/docs/en/api/errors). These tests do not establish how many times a live client will retry.

## Original archive baseline

The Linux x64 preview is an unpublished npm archive. Both manifests set `private: true`. The [installer instructions](../../../README.md#install-the-preview) require a clean, unprivileged test account. The npm registry does not supply this preview.

## What changed

`npm run pack:linux` builds TypeScript and a static Go gateway in a fresh temporary directory. It copies the local plugin, README and MIT license, removes development dependencies and package scripts, then runs npm pack. A stale local build cannot supply the gateway. The source checkout's ordinary build still refuses activation.

For the preview, both executables use the current OS account's home. A shell variable cannot select a different home. The CLI checks the platform, terminal, original Claude Code version, namespace support and launcher locations. It refuses incompatible setups, including an occupied `~/.local/bin/claude`. There is no system service or keyring in this profile. A gateway restart requires entering the CheaperInference key again with `occ`.

The trusted environment includes the terminal, account, PATH, original executable, Node installation, npm cache and installation directory. Use a dedicated test account and keep installer files outside agent workspaces. Avoid untrusted plugins, hooks, MCP servers and bypass modes. This preview does not isolate arbitrary processes running under the same UID. Do not disable existing workstation protections to satisfy the preview requirements.

## Reproduce in a disposable guest

Run each command with the repository as the snapshot root. No login or API key is needed.

```sh
termsquad sandbox run --artifact export -- bash qa/run.sh package
termsquad sandbox run --artifact export -- bash qa/run.sh main
termsquad sandbox run --artifact export -- bash qa/run.sh pair
termsquad sandbox run --artifact export -- bash qa/run.sh private-check
```

The package job downloads the pinned Claude Code distribution and prepares dependencies before isolating the network. The test harness mounts an empty temporary account home and drops privileges. Only loopback is available during the interactive CLI checks. Go is absent from the consumer PATH. The package and checksum are returned in `export/`. Verify them with `sha256sum -c SHA256SUMS` in that directory.

The first path installs the local archive with `npm install --omit=optional --ignore-scripts`. It then exercises `npx openccmodels setup` twice, `claude`, `occ` and `npx openccmodels uninstall`. The second path uses `npx --yes --package=/absolute/path/to/archive.tgz openccmodels` with the same npm options and a populated cache in an empty working directory. Both paths use the actual packaged executables. They verify signed-out setup and removal. The separate mock suites test inference routing with loopback receivers.

## Evidence

The initial red run `34404d4e-362f-4181-be0c-f4be840d06ff` lacked a packaging command. Run `3e21bc95-c8c5-44cc-879f-e43df3399932` passed both installation paths before the final README update. The main regression run `d3c6916f-0a22-4459-a7fd-d54b5f8393d4` passed all 13 checks and the routing check, including project override, tool isolation, concurrent requests, restart and pending removal.

Package run `4f6271b4-c938-40da-8c9a-cb726a6e841a` used Node 22.24.0, npm 10.9.9, Go 1.22.2 and Claude Code 2.1.354. The package job passed 12 Node tests, the Go tests and Go vet. The two interactive installation paths passed. Setup rejected a non-interactive invocation. The launcher rejected an inherited synthetic Anthropic key and an alternate HOME. Both uninstall paths preserved the default profile's settings. The installed archive was signed out throughout.

| Private artifact | Observed value |
| --- | --- |
| File | `openccmodels-0.1.0-experimental.0.tgz` |
| SHA-256 | `38579b1705c42e726a54aaf29c2503f2fa8b1b2426201cd47639d23aa453eaae` |
| Archive | 2,659,151 bytes, 18 files |
| Unpacked package | 6.1 MB reported by npm |
| Consumer node_modules | 80 MiB on disk including production dependencies with optional packages omitted |

This digest identifies the tested file. Rebuilds can differ by toolchain. The archive excludes the npm cache, Claude Code, account data and QA fixtures. No package or release was published.

The separate pair run `43bd2672-cfdb-4b42-9f30-6870533059c1` passed five mock turns through the native picker, from Claude through three distinct CheaperInference IDs and back to Claude. The fixture checked the destinations, prior context and synthetic authorization on each turn. The provider menu and status toggle triggered zero inference requests. The signed-out guest-bound run `0183efa8-2b93-46eb-a57e-8fc367d2b633` preserved an existing profile preference, verified the subscription login option and restored settings on removal.

Live provider billing, subscription eligibility and authenticated inference with this archive remain unverified. The [earlier manual session](../readiness/README.md) used a different, guest-bound build. Command Code remains mock-only.
