# OpenModelBridge

**Your favorite models in Claude Code and Codex CLI.**

[OpenModelBridge](https://github.com/termsquad/openmodelbridge) adds external models to the original CLIs and their native model pickers. A local Go gateway routes external requests. Claude Code and Codex manage their own sign-ins.

## Quick start

Run one command to configure Claude Code, Codex CLI or both.

```sh
npx openmodelbridge setup
```

**Availability.** This guide describes the Linux x64 candidate `0.1.0-experimental.10`. Until it is published, run the command from a directory with the [local candidate installed](#install-the-preview). The [public npm preview](https://www.npmjs.com/package/openmodelbridge) `0.1.0-experimental.9` supports Claude Code only. If you have that version, follow the [preview migration steps](docs/updates.md#moving-from-experimental9-to-experimental10) first.

Setup checks the original executables on PATH. It configures a single compatible assistant directly and explains why it skipped the other. With both available, the terminal shows the following choices.

```text
Which coding assistants would you like to configure?
> [x] Claude Code
  [x] Codex CLI
```

Press Enter to configure both. Use ↑ or ↓ and Space to change the selection. Esc cancels. You can also target a single assistant directly with `npx openmodelbridge setup claude` or `npx openmodelbridge setup codex`.

On first installation, connect an external provider once at the hidden prompt or press Enter to skip. Use `omb` later to add or rotate a key. Both assistants share the gateway, provider catalog and external credentials. Each keeps its own profile, login, conversations and preferences.

Run `npx openmodelbridge setup` again to add a newly installed assistant. Setup marks existing integrations and leaves their preferences and provider connections in place. Deselecting an existing integration leaves it installed. Use `omb claude off` or `omb codex off` to turn one off for subsequent launches.

Use an isolated Linux x64 account. The [live Codex trial](docs/validation/codex/account-keyring.md) covered ChatGPT and CheaperInference, tool results, resume and keyring recovery. Command Code, RouterPlus and Fireworks Nexus have mock coverage only. Technical tests do not establish contractual approval for subscription use.

## Codex setup

Use the [Linux prerequisites](#install-the-preview), Python 3 and Codex CLI **0.180.0**. Claude Code is optional. Select Codex CLI during setup.

In a new terminal, run `codex login` to sign in with ChatGPT in the dedicated profile. OpenModelBridge requires no OpenAI API key. Use `omb` to connect an external provider if you skipped that step during setup. Each external connection is shared with Claude Code. Disabling or disconnecting a provider affects both integrations after confirmation.

Run `codex` in a trusted project directory under your home, without project-level `.codex` overrides. Use `/model` to change models. Reopen Codex after connecting providers to load the new catalog. ChatGPT runs directly in Codex. The external provider runs in a separate, isolated Codex thread. The terminal stays open during switches. Confirm before sharing prior context with another provider. If you decline, reselect the previous model before sending a turn.

With external models connected, type `!omb providers` inside Codex to check connections, refresh a catalog, disable, enable or disconnect a provider. The local menu asks before disabling or disconnecting a shared provider. Enter keys only through `omb` in a separate terminal. Reopen Codex to reload model rows. Changes to provider access take effect at the gateway immediately.

The native footer shows the model, available context and token counters for the active Codex thread. Use `/statusline` to customize this terminal. Run `omb codex status-line off` or `omb codex status-line on` separately to change the default for future bridge terminals. Type `!omb status` for the latest reported model usage, cache share and approximate throughput when measurable. Throughput excludes tool turns and short bursts. Neither shortcut requests inference.

Mixed conversations can transfer text and verified `exec_command`, `write_stdin` and `apply_patch` exchanges, including the original arguments, patches and text results. Code Mode supports a single successful nested command when its nonempty output matches the visible end of the corresponding `exec` result. File contents and tool code may cross providers. Codex does not rerun previous commands to recover context. Unsupported tools, attachments, interrupted or compacted histories and missing raw events block handoff. The projected history is limited to 4,096 items and 8 MiB, with each complete turn under 1 MiB. Resume reads up to 64 MiB per original rollout.

### Resume a mixed conversation

From the same project directory, run `codex resume --last` or `codex resume <thread-id>` with the original ChatGPT thread ID. Keep ChatGPT signed in and an external provider connected. Resume opens in ChatGPT. If the last turn used an external provider, review the prompt before sharing outstanding messages and tool results with ChatGPT. Declining exits without sending a turn. You can reopen the same conversation later.

Resume requires a completed native turn and an intact history from this build. The model can receive transferred context that the native terminal omits from its scrollback. Recovered history must fit the transfer limits. Compacted histories, forks and conversations started with only external providers are unsupported.

| Command in a separate terminal | Next `codex` launch |
| --- | --- |
| `omb codex off` | Use the original `~/.codex` profile, login and picker. |
| `omb codex on` | Use the dedicated profile under `~/.local/share/openmodelbridge-codex` and connected models. This is the default. |

Both commands leave Claude's mode, open sessions and shared provider connections alone. Both modes keep the version and tool isolation checks. Uninstall removes the managed launchers and retains the profiles.

## Install the preview

Use **0.1.0-experimental.10** for automatic discovery. Repeating setup keeps the installed version. If adding a second CLI is interrupted, rerun setup from the same package or run uninstall to recover the pending registration.

If you tested the previous name, use that preview's original local package to uninstall it first. Setup stops if it finds an existing preview installation. OpenModelBridge keeps its own profile in `~/.local/share/openmodelbridge-claude`. It leaves earlier profiles, credentials and history in place. Sign in through Claude Code and use `omb` to connect providers in the new profile. Historical validation reports retain the names used during testing.

The preview targets native Linux x64. Install Claude Code **2.1.354**, Codex CLI **0.180.0** or both. Codex requires Python 3 at `/usr/bin/python3`. Both integrations require Node.js 22.15+ on the 22.x line or Node.js 24+, npm, OpenSSL, socat, Bash with `mapfile -d` at `/bin/bash`, util-linux flock and Bubblewrap with working unprivileged user and network namespaces. The archive includes the Go gateway and compiled CLI. Installation needs no compiler, administrator privileges or TermSquad account.

Use an unprivileged account with its real home at `/home/<user>` and no inherited provider credentials or overrides. Swap must be disabled or limited to zram devices that explicitly report no backing device. Disk swap, mixed swap and unknown backing storage block activation. Desktop sessions must use the standard runtime directory `/run/user/<uid>` and its `bus` socket. Only the gateway's keyring helpers receive that address. Do not disable host security controls to make a workstation eligible.

Setup uses `~/.local/bin` when its command names are free and take precedence on PATH. Otherwise it preserves native executables and puts launchers in `~/.local/share/openmodelbridge/bin`, adding a marked PATH entry to the default Bash or Zsh startup file. When adding an assistant later, the original launchers keep their paths. A conflicting `~/.local/bin/omb`, unsafe startup file or unsupported shell in this second mode stops setup. Uninstall removes only the managed block. A modified block requires review before removal.

Use the local archive in an empty directory outside your projects. Keep the archive for removal. Replace the sample path with its absolute path.

```sh
npm_config_omit=optional npm_config_ignore_scripts=true npx --yes --package=/path/to/openmodelbridge-0.1.0-experimental.10.tgz openmodelbridge setup
```

Alternatively, install the preview locally to use the shorter commands. Keep this directory for removal.

```sh
mkdir -p ~/openmodelbridge-preview
cd ~/openmodelbridge-preview
npm install --omit=optional --ignore-scripts /path/to/openmodelbridge-0.1.0-experimental.10.tgz
npx openmodelbridge setup
```

Run the short commands from the directory with the local installation. Both paths need npm dependencies or a populated npm cache. Open a new terminal and verify the selected launchers with `command -v claude` or `command -v codex`. Aliases, shell command caches and custom startup scripts can override PATH.

### Claude Code setup

Select Claude Code in setup, then run `claude`. The launcher replaces itself with the original executable and loads the bundled plugin for each session with [`--plugin-dir`](https://code.claude.com/docs/en/plugins/loading).

OpenModelBridge selects a dedicated Claude Code profile for its own processes. The default profile has its own history and login. Use Claude Code's official subscription sign-in in the new profile. No Anthropic API key is required. Never export the dedicated profile globally. In a synthetic test the original executable created an empty `~/.claude/daemon.json` object. Settings and history stayed intact.

Use the interactive picker for provider changes. Only a verified fresh start can introduce a new ID. **Forks and branches are unsupported.** Claude Code may create a local copy, but the gateway blocks inference for it. Resume the original conversation by ID or start a fresh `claude` session. A missing startup hook, a new ID after `/clear`, or a gateway restart before the first binding can also require a fresh session.

**Returning to Claude.** Select Claude in `/model` and continue the conversation. Some external models produce reasoning without the [signature Claude requires](https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting). OpenModelBridge automatically omits those blocks from completed turns only in the copy sent to Claude. Saved history, visible replies, signed blocks and tool exchanges stay intact.

If omitting a block would empty a message or change an unfinished tool turn, the gateway stops before sending the request. Continue with the previous provider or start a new Claude conversation in those cases. A blocked session can leave uninstall pending.

### Turn the integration off or on

Run either command in a separate terminal, then reopen `claude`.

| Command | Next launch |
| --- | --- |
| `omb claude off` | Use your original Claude Code profile, login, history, picker and status line. OpenModelBridge adds no models, commands, hooks or status line. |
| `omb claude on` | Return to your OpenModelBridge profile, provider selections and status line preference. This is the default after installation. |

The choice persists across launches and updates. Open sessions keep their original profile. Resume and continue only see the selected profile's conversations. Switching profiles copies no history or login data. If uninstall needs to resume an external session, turn the integration back on first.

The gateway keeps running so existing sessions and in-memory keys survive the switch. Both modes use the launcher, version check and tool sandbox. Protected paths can still appear in permission details. To remove the launcher and stop the gateway, use uninstall.

### Compatibility and isolation

Setup and every launcher invocation check the original executable for Claude Code 2.1.354. A different version, a failed check or an unrecognized response blocks launch, including resume. Updates are left under Claude Code's control. If Claude updates first, `omb update` can still look for a [compatible release](docs/updates.md). Launch remains blocked until the installed pin matches. The registry is simulated during preview testing. Do not launch the separate profile directly. To support another version, revalidate the sandbox, routing, picker hooks, session lifecycle and package before changing the version in `cli/compatibility.ts`.

The launcher supplies the sandbox policy and tool deny rules through [command-line settings](https://code.claude.com/docs/en/sandbox-admin-config#limit-how-a-repository-can-loosen-bash-sandboxing). It preserves ordinary project and local settings and rejects caller-supplied inline sandbox overrides. Use trusted projects with no arbitrary hooks, host-capable plugins, MCP servers or bypass modes. This protects the tested tool paths only. A program running freely as the account owner can exercise that account's authority.

### Connect a provider

The hidden prompt runs in a short-lived instance of the Go binary with core dumps disabled. It sends the key directly to the gateway over the authenticated local connection. The Node CLI receives the result and provider status. Only enter the key after the hidden prompt appears.

Claude Code and Codex share one connection per external provider. Each CLI manages its own native sign-in. Check the storage mode before entering a key or run `omb providers` later.

- **Linux keyring** uses an unlocked, persistent default Secret Service collection, `/usr/bin/secret-tool` (libsecret-tools) and `/usr/bin/busctl`. Use a trusted, password-protected keyring. After a gateway restart, the provider is available again when the keyring is unlocked. If you see **Keyring unavailable**, unlock it and run `omb providers` to refresh the picker. Reopen Codex to reload the model list.
- **Memory only** applies to new connections without the required tools or session bus. These keys expire when the gateway exits. To move an existing temporary connection to a working Linux keyring, enter the key once more in `omb`. An upgrade does not automatically copy keys to persistent storage.

Disabling a provider keeps its key. If a keyring write starts and cannot be confirmed, the provider stays disabled and the bridge keeps its reference to the entry. Retry with `omb` or disconnect the provider to clear the entry. Disconnecting or uninstalling removes saved entries. Unlock the keyring first. If removal is interrupted, unlock it and repeat the same command.

If you disconnect the active provider or it retires the selected model, use `/model` to explicitly choose an available destination. The gateway retains the previous model ID for that switch. It cannot route to a removed model. The new provider may receive prior context.

Setup opens the provider menu. You can press Enter to skip it. To add another provider or update a key later, run **`omb`** in a private terminal. No arguments are needed.

1. Type a provider number or name, such as `1` or `CheaperInference`. Names are case-insensitive. Claude Code manages the native subscription separately.
2. At `API key (hidden)`, enter the provider key and press Enter. In the offline fixture, use synthetic keys only. An empty entry leaves the current key unchanged.
3. After the catalog loads, use `/model` in Claude Code. The menu closes after one connection.

| Number | Provider | Code | Catalog |
| --- | --- | --- | --- |
| 1 | CheaperInference | `ci` | Streaming text models with tools and Messages |
| 2 | [Command Code](https://commandcode.ai/docs/provider) | `cc` | Models advertising Messages. Provider API access required |
| 3 | [RouterPlus](https://app.routerplus.com/docs/api-models) | `rp` | Chat models returned for the key in Anthropic format |
| 4 | [Fireworks Nexus](https://docs.fireworks.ai/nexus/open-models) | `fw` | Coding models, aliases and the `auto` route |

Use any code above in place of `ci` in the shortcuts below. Command Code exposes a public catalog, so **Key configured** means the key is loaded. Account access is checked by Command Code on a real request. No test prompt is sent. A catalog entry does not guarantee every tool or parameter works on your plan.

Select **Fireworks Nexus · auto** in `/model` to let [Nexus Auto](https://docs.fireworks.ai/nexus/auto) choose a model per turn. Like the [Nexus CLI](https://github.com/fw-ai-external/nexus-cli/blob/main/packages/setup-cli/lib/fireworks/model-list.mjs#L200-L218), the picker includes Auto even if a successful catalog only lists individual models. The status line names the selected route. Fireworks can use Provider Keys configured on its account. OpenModelBridge sends only the Fireworks key to Fireworks. It never uses Auto as a recovery route.

Never pass keys on the command line or paste them into Claude Code or Codex.

For inference requests, HTTP 401 indicates a credential problem, 403 indicates denied access and 429 indicates a rate or usage limit. The gateway returns a sanitized provider name and message. It never switches providers or replays requests. It signals that transient failures may be retried by the client. A 429 needs a valid retry delay or explicit retry hint. An upstream refusal to retry takes precedence.

### Inside Claude Code

Setup asks before replacing an existing status line.

**Tool approvals.** In a live DeepSeek session through CheaperInference, Claude Code warned that its server-side Auto Mode check was unavailable. Actions requiring that check may prompt for approval even when the footer says Auto Mode is on. Review each prompt. The [Auto mode server row in `/status`](https://code.claude.com/docs/en/llm-gateway-protocol#debug-auto-mode-checks) shows whether the check reaches the session.

| Command | Behavior |
| --- | --- |
| `/model` | Select a native model or any compatible model from a connected provider |
| `/providers` | Choose a provider by name, see its status and model count, then choose an action |
| `/providers connect ci` | Show instructions for connecting or rotating a key |
| `/providers refresh ci` | Refresh the catalog immediately |
| `/providers disable ci` or `/providers enable ci` | Suspend or revalidate CheaperInference |
| `/providers disconnect ci` | Forget the credential and remove its rows |
| `/status-line off` or `/status-line on` | Restore the previous status line or enable the compact display |

In `/providers`, use the arrow keys and Enter. **Connect** and **Update API key** guide you to `omb` in a separate terminal. **Disable** keeps the key and removes the models from the picker. **Disconnect** forgets the key. Both actions ask for confirmation, including direct shortcuts. Press Esc to leave a prompt.

In a private terminal, run `omb providers` to see status and model counts. Use `omb providers refresh ci`, `omb providers disable ci`, `omb providers enable ci` or `omb providers disconnect ci` to manage a provider. Replace `ci` with its short code. Provider changes apply to all enabled integrations. Type `yes` to confirm disabling or disconnecting. Run `omb` without arguments to enter a key at the hidden prompt.

Each eligible catalog ID gets its own row in `/model`. For example, the offline pair fixture lists `CheaperInference · shared`, `CheaperInference · lab-coder` and `CheaperInference · lab-reasoner`. Duplicate IDs within a provider are collapsed. The same ID at two providers stays separate. Catalogs refresh on demand after 24 hours or immediately with **Refresh models**. Switching providers can share previous instructions, files, tool results and messages with the provider.

The speed bar shows approximate output tokens per second for the last reliably measured stream. Each full block (`█`) represents 50 TPS. The next cell uses the terminal's text color at different densities. At 75 TPS, one block is full and the next is half shaded (`▒`). A darker shade (`▓`) marks a nearly full block. The bar fills at 500 TPS and the number continues above it.

```text
CheaperInference · lab-coder · █▒░░░░░░░░ ~75 TPS · 80% cache · 1250 tokens in / 320 tokens out
```

The gateway divides the provider's [cumulative output count](https://platform.claude.com/docs/en/build-with-claude/streaming) by the time from `message_start` to the final usage delta. This measures delivery at the gateway and can include network delays. It excludes time before the stream and tool execution between requests. A read-only local lookup retrieves the latest in-memory sample for the session and model. The last valid rate stays visible while idle, including when Claude updates or clears its token counters. Errors, non-stream responses and content deltas spanning less than 250 ms leave that rate unchanged. Switching models or restarting the gateway clears the sample. Until a reliable stream completes, the bar is hidden.

Cache and input/output counts come from [Claude Code's local status fields](https://code.claude.com/docs/en/statusline#context-window-fields) for the latest response. Input includes cache reads and writes. Missing or invalid counts hide the pair.

## Updates

The gateway checks the npm `latest` tag every six hours during use. The status line offers `omb update` only for a newer stable version. A prerelease on either tag is ineligible. For experimental.9 → experimental.10, follow the [preview migration steps](docs/updates.md#moving-from-experimental9-to-experimental10).

Close Claude and Codex sessions with `/exit`. Run `omb update` in a separate terminal, review both versions and answer `y` to install. If the command is missing, use `npx openmodelbridge@latest update` from a clean directory. Both commands require an existing installation with the update protocol.

A compatible stable update replaces the gateway, CLI and plugin together. Settings, history and connected providers stay in place. Normal system or gateway restarts still clear RAM-only credentials. See [updates and publishing](docs/updates.md) for compatibility limits, rollback and the release workflow.

## Safe removal

Close other sessions first. If you used the archive directly, repeat its setup command with `uninstall` in place of `setup`. For a local installation, run `npx openmodelbridge uninstall` from the preview installation directory.

Close idle launcher sessions and any open `omb` provider menus too. Finish or exit setup before starting removal. Setup and uninstall exclude each other, including while a prompt is open. If removal is interrupted, rerun the same uninstall command from the original archive or local package. Before cleanup begins, the command reviews outstanding sessions again. After approval and credential removal it resumes cleanup, even if the launcher links or application directory are already gone.

The gateway freezes routing during the review. Choose `pending` to leave the freeze in place or `cancel` to resume normal service. For each affected conversation, explicitly consent before continuing with Claude. The next message is yours to write. A switch may share prior context with Anthropic and incur charges. Deferred, unreadable or uncertain sessions can prevent removal. Never remove the routing settings by hand to bypass a pending migration. Only after successful removal of a local installation, run `npm uninstall openmodelbridge` in the same directory to remove the local package.

Uninstall retains the separate Claude Code profile and its history in `~/.local/share/openmodelbridge-claude`. It does not merge conversations into the default profile. A blocked child containing external history can leave removal pending. This build has no automatic way to migrate an unverified child.

## Development

Build the private archive on Linux with Node.js, npm and Go 1.22 or later. Run `npm ci --omit=optional --ignore-scripts` followed by `npm run pack:linux`. The pack command compiles fresh binaries in a temporary directory, includes the plugin and MIT license, and writes the archive in the project root. Both manifests keep publication disabled. The ordinary `npm run build` output stays inactive. Do not use a raw root-level `npm pack` as a release candidate.

The installation command stays `npx openmodelbridge setup` across the roadmap. The only runtime exercised here is an isolated Linux x86-64 guest.

| Order | Target | Status |
| --- | --- | --- |
| 1 | Linux x64 | Public Claude Code preview and experimental Codex candidate |
| 2 | macOS | Go cross-compilation only |
| 3 | Windows with WSL2 | Detected separately, activation blocked |
| 4 | Native Windows | Go cross-compilation only |

The product has no TermSquad runtime dependency. The test harness is for isolated TermSquad guest snapshots only. It downloads the pinned official CLI and test dependencies, then confines the interactive run to loopback. Guest preparation uses elevated privileges for the network namespace and lab dependencies. The product runs unprivileged.

```sh
termsquad sandbox run --artifact export -- bash qa/run.sh package
termsquad sandbox run --artifact export -- bash qa/run.sh update
termsquad sandbox run --artifact export -- bash qa/run.sh
termsquad sandbox run --artifact export -- bash qa/run.sh providers
termsquad sandbox run --artifact export -- bash qa/run.sh pair
termsquad sandbox run --artifact export -- bash qa/run.sh launcher
termsquad sandbox run --artifact export -- bash qa/run.sh profiles
termsquad sandbox run --artifact export -- bash qa/run.sh retirement
```

See [Linux installation and recovery checks](docs/validation/compatibility/README.md). Read [the implementation report](docs/mvp.md) for reproduction details, scope, limitations and the evidence files. Original [feasibility reports](docs/validation/) and [experiment sources](experiments/) are preserved. [MIT license](LICENSE).
