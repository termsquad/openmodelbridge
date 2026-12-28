# OpenModelBridge user guide

[Quick start](../README.md#install-the-preview) · [Codex](#switching-models-in-codex) · [Providers](#connecting-providers) · [Status line](#status-line) · [Security](#security-and-limits) · [Uninstall](#removing-openmodelbridge)

## Requirements

The experimental npm package supports **native Linux x64** with **Claude Code 2.1.354**, **Codex CLI 0.180.0** or both. Codex requires Python 3 at `/usr/bin/python3`. macOS, WSL and native Windows are unsupported.

- Use a dedicated, unprivileged account with its real home under `/home`. Use a clean terminal without inherited provider credentials, endpoint overrides or a custom `CLAUDE_CONFIG_DIR`.
- Install Node.js 22.15 or later in the 22.x series, or Node.js 24 or later, plus npm, OpenSSL, socat, util-linux `flock`, Bubblewrap and Bash with `mapfile -d` at `/bin/bash`.
- Bubblewrap needs working unprivileged user and network namespaces. Swap must be off or use verified RAM-only zram without a backing device. Setup rejects disk-backed or unknown swap. Keep host security controls in place.
- Run `npx openmodelbridge setup` from a clean directory without project-level overrides. Setup checks for conflicting policies. The package includes the compiled gateway and needs no compiler, administrator privileges or TermSquad account.

If you used a private preview or the former OpenCCModels package, uninstall it with its original archive first. For experimental.9, follow the [migration steps](updates.md#moving-from-experimental9-to-experimental10).

## Choosing assistants

Setup detects compatible executables on PATH. With one available, setup configures it directly. With both, press Enter to accept both, use the arrow keys and Space to change the selection, or press Esc to cancel. You can also run `npx openmodelbridge setup claude` or `npx openmodelbridge setup codex`.

Repeat setup with the same package to add another assistant. Existing integrations, settings and provider connections stay in place even if you deselect an assistant. If adding a second assistant is interrupted, rerun setup or uninstall with the same package. Repeating setup does not upgrade the launcher.

Setup uses `~/.local/bin` when the names are available and it takes precedence on PATH. Otherwise it can add a marked PATH block to your Bash or Zsh startup file and use `~/.local/share/openmodelbridge/bin`. Open a new terminal and run `command -v claude` or `command -v codex` to confirm the launcher is first. Check aliases and PATH if the picker is missing.

## Launching Claude Code

The launcher runs the original executable with a separate Claude Code profile at `~/.local/share/openmodelbridge-claude`. Sign in there through Claude Code. Keep the profile under launcher control. Never export its path globally or open it directly with the original binary.

- `omb claude off` restores the original profile, picker, commands and status line the next time you run `claude`.
- `omb claude on` returns to the separate profile. Resume and continue see only the selected profile’s history.

Existing sessions keep their profile. The gateway stays alive, and the launcher checks the Claude Code version and applies tool isolation in both modes. If a Claude Code update blocks launch, close existing sessions and try `omb update`. If no compatible release exists, keep the profile intact. See [version recovery](updates.md#recovering-after-a-claude-code-change).

## Switching models in Codex

In a new terminal, run `codex login` to sign in with ChatGPT in the dedicated profile at `~/.local/share/openmodelbridge-codex`. You do not need an OpenAI API key. Run `codex` in a trusted project under your home without project-level `.codex` overrides. Reopen Codex after connecting providers to load the updated catalog.

Use `/model` to switch without closing the terminal. ChatGPT runs directly in Codex. External models use isolated threads. Review the prompt before sharing earlier context with another provider. If you decline, reselect the previous model before sending another message.

OpenModelBridge can transfer text and verified `exec_command`, `write_stdin` and `apply_patch` exchanges, including arguments, patches and text results. Code Mode supports a single successful nested command when its nonempty output matches the visible end of the corresponding `exec` result. Previous commands are never rerun to recover context. Unsupported tools, attachments, interrupted or compacted histories and missing raw events block transfer. The limits are 4,096 items, 8 MiB total, under 1 MiB per complete turn and 64 MiB read per original rollout on resume.

### Resume a mixed conversation

From the same directory, run `codex resume --last` or `codex resume <thread-id>` with the original ChatGPT thread ID. Stay signed in to ChatGPT and keep the external provider connected. Resume opens in ChatGPT. If the last turn used an external provider, you can decline to share outstanding context and exit without sending a turn. You can reopen the conversation later.

Resume requires a completed native turn and intact history from this build. Transferred context may include content missing from the terminal scrollback. Forks, compacted histories and conversations started with only external providers are unsupported.

Use `omb codex off` to return to the original `~/.codex` profile on the next launch and `omb codex on` to restore the dedicated profile. Both modes keep version and isolation checks. Neither changes Claude’s mode, open sessions or shared provider connections.

## Connecting providers

Run `omb` in a private terminal and enter a number, name or short code. Wait for `API key (hidden)` before typing your key. An empty entry keeps the current key. Reopen `omb` to connect another provider.

| Number | Provider | Code | Catalog and access |
| --- | --- | --- | --- |
| 1 | [CheaperInference](https://api.cheaperinference.com/docs/integrations/setup/claude-code) | `ci` | Streaming text models with tools and Messages. The provider may route the selected model across its infrastructure. |
| 2 | [Command Code](https://commandcode.ai/docs/provider) | `cc` | Requires Provider API access. The catalog is public, so **Key configured** means the key is loaded. A real request checks account access. |
| 3 | [RouterPlus](https://app.routerplus.com/docs/api-models) | `rp` | Chat models returned for the key in Anthropic format. |
| 4 | [Fireworks Nexus](https://docs.fireworks.ai/nexus/open-models) | `fw` | Coding models, aliases and [Auto](https://docs.fireworks.ai/nexus/auto). Auto can use provider keys configured in your Fireworks account. |

Connections are shared. Disabling or disconnecting a provider affects both assistants after confirmation. Use `omb providers` in a terminal to see storage mode, status and model counts. With an external catalog, type `!omb providers` in Codex while idle. Reopen Codex to reload the picker. Access changes take effect at the gateway immediately.

In Claude Code, use the arrow keys and Enter in `/providers`. Press Esc to leave a prompt. Management commands do not run inference. Catalogs refresh on demand after 24 hours. Replace `ci` below with any provider code.

| Shortcut | Effect |
| --- | --- |
| `/providers connect ci` | Show instructions for connecting or rotating a key. |
| `/providers refresh ci` | Fetch the current catalog immediately. |
| `/providers disable ci` | Remove the models from the picker and keep the key. |
| `/providers enable ci` | Revalidate and restore available models. |
| `/providers disconnect ci` | Forget the key after confirmation. |

In a private terminal use `omb providers refresh ci`, `omb providers disable ci`, `omb providers enable ci` or `omb providers disconnect ci`. Type `yes` to confirm disabling or disconnecting.

If the active provider disconnects or removes a model, use `/model` to choose an available destination. The gateway never silently switches providers. HTTP 401 usually indicates a credential problem, 403 indicates denied access and 429 indicates a rate or usage limit.

### Key storage

The hidden prompt runs in a short-lived Go process with core dumps disabled. It sends the key to the gateway over authenticated loopback. Node receives only status information. Never enter a key in a conversation or command argument.

- **Linux keyring** requires an unlocked, persistent default Secret Service collection, `/usr/bin/secret-tool`, `/usr/bin/busctl` and the standard session bus at `/run/user/<uid>/bus`. Use a trusted, password-protected keyring. If you see **Keyring unavailable**, unlock it, run `omb providers` and reopen Codex.
- **Memory only** applies to new connections without the required tools or session bus. Reconnect after the gateway exits. To move a temporary key to a working keyring, enter it again in `omb`. An upgrade never copies it to persistent storage automatically.

If a keyring write cannot be confirmed, the provider stays disabled. Retry with `omb` or disconnect it to clear the entry. Disconnecting and uninstalling remove saved entries. Unlock the keyring first and repeat the same command after an interruption.

## Status line

**Codex** uses its native footer for the active thread’s model, available context and token counts. Use `/statusline` for the current terminal and `omb codex status-line off` or `omb codex status-line on` for future launches. With external models connected, type `!omb status` while idle to see recent usage, cache share and approximate speed for eligible text turns. Tool turns, reasoning items and short bursts do not produce speed samples.

### Claude Code

Setup enables the line by default and asks before replacing an existing one. `/status-line off` restores the previous line without changing provider access. Use `/status-line on` to bring it back.

Here’s an example with illustrative values.

```text
Fireworks Nexus · auto · █▒░░░░░░░░ ~75 TPS · 80% cache · 1250 tokens in / 320 tokens out
```

Each full block represents 50 output tokens per second. The bar fills at 500 TPS and the numeric rate continues above it. Speed measures stream delivery at the gateway, including network delays and excluding time between requests spent running tools. The last reliable sample stays visible until you switch models or the gateway restarts.

Cache usage and token counts come from Claude Code. The input total includes cache reads and writes. Unavailable metrics are omitted. For Nexus Auto the line identifies the selected route.

## Security and limits

- **Context leaves your machine.** The gateway runs on loopback. The selected provider receives your request, which can include earlier instructions, messages, code and tool results. OpenModelBridge runs no remote relay.
- **Credentials stay separate.** Each assistant manages its own sign-in. The local gateway forwards Claude’s live subscription authorization only to Anthropic. External requests carry the selected provider’s key. See [key storage](#key-storage).
- **Use trusted projects.** Unrestricted hooks, host-capable plugins, MCP servers, bypass modes and arbitrary programs running as your account fall outside the tested protections. The sandbox can limit network-dependent tools. External turns may require manual tool approval even in Auto Mode.
- **Resume the original conversation.** Forks and branches are unsupported. In Claude Code, an unverified session ID, a missing startup hook or a gateway restart before the first turn can block inference. Start a fresh session if the original cannot be verified.
- **Returning to Claude.** The gateway can omit unsigned reasoning from completed external turns in the outgoing copy. Saved history, signed reasoning, visible replies and tool exchanges stay intact. If that would empty a message or change an unfinished tool turn, the request stops. Finish the turn with the previous provider or start a new conversation.

Live tests covered CheaperInference with [Claude Code](validation/readiness/README.md#manual-retest-on-5558b9b) and [Codex](validation/codex/account-keyring.md). Command Code, RouterPlus and Fireworks Nexus have mock coverage only. Technical tests do not establish contractual approval for subscription use. See [profile isolation](validation/profiles/README.md) and [recovery checks](validation/preview-recovery.md).

## Removing OpenModelBridge

Close all Claude Code and Codex sessions, including idle ones, and exit setup and any `omb` menus. Run `npx openmodelbridge uninstall` in a separate terminal. For a local archive, repeat its setup command with `uninstall` in place of `setup`.

Routing pauses during review. If a conversation needs migration, turn the integration on and explicitly consent before resuming with Claude. Your next message can send prior context to Anthropic and incur charges. The tool waits for you to type that message and verifies a successful native turn.

- Choose `pending` to keep routing paused or `cancel` to resume normal service.
- If interrupted, rerun the same uninstall command. Unresolved sessions can prevent removal. Keep the routing settings in place until review finishes.
- The uninstaller restores the settings and PATH entries it owns. Both dedicated profiles and their conversations remain on disk, separate from your original history.

## Building from source

In an isolated Linux development environment, use Node.js, npm and Go 1.22 or later. Run `npm ci --omit=optional --ignore-scripts` followed by `npm run pack:linux` for a private test archive. The default source build stays inactive. A raw root-level `npm pack` is unsuitable for installation.

The [regression suite](validation/preview-recovery.md) uses disposable TermSquad guests, a pinned Claude Code distribution and synthetic credentials. Use one fresh guest per case. For example, run `termsquad sandbox run --artifact export -- bash qa/run.sh package` from the repository. See the [historical MVP report](mvp.md) for early experiments.
