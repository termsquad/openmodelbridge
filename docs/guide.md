# OpenModelBridge user guide

[Quick start](../README.md#install-openmodelbridge) · [Codex](#switching-models-in-codex) · [Providers](#connecting-providers) · [Status line](#status-line) · [Security](#security-and-limits) · [Uninstall](#removing-openmodelbridge)

## Requirements

The npm package supports **native Linux x64** with Claude Code, Codex CLI or both. The compatibility checks have been exercised with Claude Code 2.1.354 and 2.1.358 and Codex CLI 0.180.0. Other releases must pass the same checks. Codex requires Python 3 at `/usr/bin/python3`. macOS, WSL and native Windows are unsupported.

- Use a dedicated, unprivileged account with its real home under `/home`. Use a clean terminal without inherited provider credentials, endpoint overrides or a custom `CLAUDE_CONFIG_DIR`.
- Install Node.js 22.15 or later in the 22.x series, or Node.js 24 or later, plus npm, OpenSSL, util-linux `flock`, Bubblewrap and Bash with `mapfile -d` at `/bin/bash`.
- Claude Code needs `socat` for its mandatory Linux sandbox. OpenModelBridge prefers a compatible system copy and otherwise uses [bundled socat 1.8.1.3](../third-party/socat/README.md) for the Claude process tree only. No administrator access or shell configuration is needed for this helper. A failed integrity or execution check blocks Claude. Codex does not use it.
- Bubblewrap needs working unprivileged user and network namespaces. Disk swap can stay enabled. The native helper needs OpenSSL 3 and enough locked memory for each process. If Linux refuses the lock, setup and local maintenance remain available. The helper blocks credential entry and authenticated requests.
- Run `npx openmodelbridge setup` from your home directory or a directory without project-level overrides. Your personal `~/.claude/settings.json` stays in place. Setup checks for conflicting policies. The package includes the compiled gateway and needs no compiler, administrator privileges or TermSquad account.

Codex setup queries the local app-server in an empty profile without network access. It starts an ephemeral thread without sending a turn. If Linux denies nested Bubblewrap namespaces, OpenModelBridge checks whether the installed Codex CLI can run tools through its own local `exec-server`. The app-server stays confined. Each tool runs in a separate sandbox. Setup and each launch verify that a tool can read its workspace, cannot read a private test file, has separate process and network namespaces and cannot open a TCP socket. An unsuccessful check blocks Codex. The CLI may still warn about nested Bubblewrap inside the app-server.

An empty `/etc/codex` is allowed. The TermSquad system permission bridge requires Python's `tomllib`, the root-owned hook executable and a matching enabled managed `PermissionRequest` hook. Additional managed rules that cannot be verified across both provider profiles block Codex. Ask the administrator to review a reported conflict. Leave managed settings intact.

With the managed hook and separate executor, Codex uses its native `untrusted` approval policy. Review command prompts in Codex. Approval leaves the workspace and network restrictions in force.

For compatible installations, close both assistants and use [`omb update`](updates.md#updating-an-existing-installation). For a stopped 0.2.0 gateway, follow the recovery instructions in that guide. For an incompatible private build or the former OpenCCModels package, use its original archive for removal.

## Choosing assistants

Setup detects compatible executables on PATH. With one available, setup configures it directly. With both, press Enter to accept both, use the arrow keys and Space to change the selection, or press Esc to cancel. You can also run `npx openmodelbridge setup claude` or `npx openmodelbridge setup codex`.

Repeat setup with the same package to add another assistant. Existing integrations, settings and provider connections stay in place even if you deselect an assistant. If adding a second assistant is interrupted, rerun setup or uninstall with the same package. Repeating setup does not upgrade the launcher.

Setup uses `~/.local/bin` when the names are available and it takes precedence on PATH. Otherwise it can add a marked PATH block to your Bash or Zsh startup file and use `~/.local/share/openmodelbridge/bin`. Open a new terminal and run `command -v claude` or `command -v codex` to confirm the launcher is first. Check aliases and PATH if the picker is missing.

## Launching Claude Code

The launcher runs the original executable with a separate Claude Code profile at `~/.local/share/openmodelbridge-claude`. Sign in there through Claude Code. The launcher can start the official login before creating the private network namespace. You can also run `claude auth login` separately. Keep the profile under launcher control. Never export its path globally or open it directly with the original binary.

Each integrated session has its own loopback listener. The launcher checks the network namespace before passing the listener to the host-side relay. Claude trusts the public service certificate. The protected relay holds the private identities and authenticates to the gateway. The original CLI runs inside the private network, so features that require a direct Internet connection may be unavailable.

**Bash on restricted hosts.** On the [tested TermSquad VM](validation/claude-bash.md), Bubblewrap cannot start inside Claude's private namespace. Start Claude in a project directory below your home. Approved foreground commands run in a separate sandbox with a private copy of the project at `/work`. Use relative paths. A successful command can save ordinary files, build output and local Git commits. Bash has no network access. Package installation requires locally available packages.

The bridge checks the changes before saving them. A failed command, a conflicting user edit or a protected change discards the proposed batch. New or modified links and most hidden paths are protected, including Claude settings, Git configuration and hooks. Large or unsupported projects retain read-only Bash access. Use native `Edit` or `Write` for ordinary project edits in that case. See [workspace limits](validation/claude-bash.md#project-writes).

This limited mode requires the standard bridge policy and default permissions (Manual Mode in Claude Code 2.1.358). If Auto Mode is active, Shift+Tab cycles permission modes for the session. Additional project settings, custom tool timeouts, background jobs and unrecognized failures stay with Claude's native sandbox and may fail on these hosts. Each delegated command has a 20-second limit and a fresh temporary home. The mandatory sandbox remains enabled. Codex uses its own executor.

- `omb claude off` restores the original profile, picker, commands and status line the next time you run `claude`.
- `omb claude on` returns to the separate profile. Resume and continue see only the selected profile’s history.

Existing sessions keep their profile. The gateway stays alive, and the launcher checks Claude Code capabilities and applies tool isolation in both modes. If a Claude Code update blocks launch, close existing sessions and try `omb update`. If no compatible release exists, keep the profile intact. See [version recovery](updates.md#recovering-after-a-claude-code-change).

## Switching models in Codex

In a new terminal, run `codex login` to sign in with ChatGPT in the dedicated profile at `~/.local/share/openmodelbridge-codex`. You do not need an OpenAI API key. Run `codex` in a trusted project under your home without project-level `.codex` overrides. Reopen Codex after connecting providers to load the updated catalog.

Use `/model` to switch without closing the terminal. ChatGPT runs directly in Codex. External models use isolated threads. Review the prompt before sharing earlier context with another provider. If you decline, reselect the previous model before sending another message.

OpenModelBridge can transfer text and verified `exec_command`, `write_stdin` and `apply_patch` exchanges, including arguments, patches and text results. Code Mode supports a single successful nested command when its nonempty output matches the visible end of the corresponding `exec` result. Previous commands are never rerun to recover context. Unsupported tools, attachments, interrupted or compacted histories and missing raw events block transfer. The limits are 4,096 items, 8 MiB total, under 1 MiB per complete turn and 64 MiB read per original rollout on resume.

### Resume a mixed conversation

From the same directory, run `codex resume --last` or `codex resume <thread-id>` with the original ChatGPT thread ID. Stay signed in to ChatGPT and keep the external provider connected. Resume opens in ChatGPT. If the last turn used an external provider, you can decline to share outstanding context and exit without sending a turn. You can reopen the conversation later.

Resume requires a completed native turn and intact history from this build. Transferred context may include content missing from the terminal scrollback. Forks, compacted histories and conversations started with only external providers are unsupported.

Use `omb codex off` to return to the original `~/.codex` profile on the next launch and `omb codex on` to restore the dedicated profile. Both modes keep compatibility and isolation checks. Neither changes Claude’s mode, open sessions or shared provider connections.

## Connecting providers

Run `omb` in a private terminal and enter a number, name or short code. On the first connection, create and confirm one passphrase for all providers. Choose the region and access type that match your key. Wait for `API key (hidden)` before typing it. An empty entry keeps the current key. Reopen `omb` to connect another provider.

When a provider returns the models available to your account, the picker uses that list. When only a general catalog is available, select the models included in your subscription. To change the selection, reopen `omb`, choose the provider and press `m`. The selection survives restarts. A model removed from the catalog requires a new selection if it returns.

| Number | Provider | Code | Catalog and access |
| --- | --- | --- | --- |
| 1 | [CheaperInference](https://api.cheaperinference.com/docs/integrations/setup/claude-code) | `ci` | Streaming text models with tools and Messages. The provider may route the selected model across its infrastructure. |
| 2 | [Command Code](https://commandcode.ai/docs/provider) | `cc` | Requires Provider API access. The catalog is public, so **Key configured** means the key is loaded. A real request checks account access. |
| 3 | [RouterPlus](https://app.routerplus.com/docs/api-models) | `rp` | Chat models returned for the key in Anthropic format. |
| 4 | [Fireworks Nexus](https://docs.fireworks.ai/nexus/open-models) | `fw` | Coding models, aliases and [Auto](https://docs.fireworks.ai/nexus/auto). Auto can use provider keys configured in your Fireworks account. |

| 5 | [OpenDesign](https://open-design.ai/help/cloud-api/) | `od` | Cloud API key. Select workspace models for Go, Go Plus, Go Pro or Go Max. |
| 6 | [OpenCode Go](https://opencode.ai/docs/console/go) | `oc` | Go key and workspace catalog. Go receives one stable session ID per conversation for routing and prompt caching. |
| 7 | [OMP Pass](https://pass.omp.sh/) | `omp` | Personal Stencil key. The externally authorized chat model is `deepseek/deepseek-v4.1-flash`. |
| 8 | [Z.AI GLM Coding Plan](https://docs.z.ai/devpack/latest-model) | `zai` | Coding Plan key. Choose Z.AI or BigModel for China. |
| 9 | [Kimi Code](https://www.kimi.com/en/help/kimi-code/membership-guide) | `kimi` | Kimi Code key. Choose international or China and confirm membership models. Kimi requires the real client identifier. |
| 10 | [MiniMax Token Plan](https://platform.minimax.io/docs/m-plan/faq) | `mm` | Use the subscription key for your region and confirm your plan’s models. |
| 11 | [Xiaomi MiMo Token Plan](https://mimo.mi.com/platform/docs/en-US/tokenplan/subscription) | `mimo` | Choose Singapore (default), China or Europe and use the Token Plan key for that region. |
| 12 | [Alibaba Cloud Coding Plan](https://www.alibabacloud.com/help/en/model-studio/coding-plan) | `ali` | Dedicated plan key for interactive coding tools. Automated scripts, application backends and batch calls are prohibited. |
| 13 | [StepFun](https://platform.stepfun.ai/docs/en/step-plan/tool-integrations) | `step` | Select Step Plan or the standard API and the region. The standard API uses pay-as-you-go billing. |
| 14 | [OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection) | `or` | Uses your account’s model and routing preferences, including OpenRouter’s internal fallback settings. |
| 15 | [DeepSeek API](https://api-docs.deepseek.com/guides/anthropic_api/) | `ds` | API key and live model list with Messages capabilities. |
| 16 | [Charm Hyper](https://next-docs.charm.land/hyper/getting-started.html) | `hyper` | Hyper key and public catalog. Confirm access in `omb`. |
| 17 | [Wafer Serverless](https://docs.wafer.ai/serverless) | `wafer` | Wafer key and live catalog. Models must support streamed Messages and tool calls. |

For MiMo, `omb` discovers models at `/v1/models` and sends Messages to `/anthropic/v1/messages` on the selected subscription host. If you used the earlier International option, reconnect with `omb`, choose your region and enter a Token Plan key. The old connection stays disabled. To change regions, press `r` and enter the new region’s key. Use `/model` to select the new route in an existing conversation.

Connections are shared. Disabling or disconnecting a provider affects both assistants after confirmation. Use `omb providers` in a terminal to see storage mode, status and model counts. With an external catalog, type `!omb providers` in Codex while idle. Reopen Codex to reload the picker. Access changes take effect at the gateway immediately.

In Claude Code, use the arrow keys and Enter in `/providers`. Choose **More providers** to advance through the list. Press Esc to leave a prompt. Management commands do not run inference. Catalogs refresh on demand after 24 hours. Replace `ci` below with any provider code.

| Shortcut | Effect |
| --- | --- |
| `/providers connect ci` | Show instructions for connecting or rotating a key. |
| `/providers refresh ci` | Fetch the current catalog immediately. |
| `/providers disable ci` | Remove the models from the picker and keep the key. |
| `/providers enable ci` | Revalidate and restore available models. |
| `/providers disconnect ci` | Forget the key after confirmation. |

In a private terminal use `omb providers refresh ci`, `omb providers disable ci`, `omb providers enable ci` or `omb providers disconnect ci`. Type `yes` to confirm disabling or disconnecting.

If the active provider disconnects or removes a model, use `/model` to choose an available destination. OpenModelBridge sends each request to the selected provider once. A provider may apply its own routing policy. HTTP 401 usually indicates a credential problem, 403 indicates denied access and 429 indicates a rate or usage limit.

### Custom providers

Choose **Custom Provider** in `omb` for each OpenAI-compatible endpoint. Enter a name and a Base URL that serves `chat/completions`. Use the API root, including its path prefix. For example, an Ollama server can use `http://127.0.0.1:11434/v1` and LM Studio can use `http://127.0.0.1:1234/v1`. For llama.cpp, vLLM, LiteLLM and Bifrost, use the URL configured for your server.

1. Choose discovery or enter model IDs manually. If the server lacks `models`, enter the IDs it serves.
2. Enter the key at the hidden prompt or explicitly confirm an unauthenticated connection.
3. Select models with streaming and tool calling enabled. The server and model must both support them. Some servers require a tool parser or chat template.

Remote services require public HTTPS. Loopback accepts HTTP or HTTPS. The gateway rejects redirects, embedded credentials, URL queries, private network destinations outside loopback and OpenModelBridge’s own ports.

Each instance has independent settings, a catalog and a route code. Use `omb providers` to find the code, then choose that instance in `omb` to rename it, edit models or change its URL. Disconnecting a custom instance deletes its configuration and forgets its key. Disabling it retains both.

A new URL, region or access type creates a new route and requires fresh credentials where applicable. Use the new code shown by `omb providers`. Existing conversations require explicit model selection before sending context to that destination. Renaming or editing the model list preserves the route.

### Key storage

Run `omb unlock` once after a gateway or system restart. Reopen Codex to reload the catalog. Claude and Codex sessions share the unlocked gateway. Choose a long passphrase of at least 12 printable ASCII characters. Keep it somewhere safe. Losing it prevents recovery of the encrypted keys.

- **Linux keyring** uses an unlocked persistent Secret Service collection, `secret-tool`, `busctl` and the standard user bus. Unlock the collection when required. An unavailable collection keeps its existing storage assignment.
- **Encrypted file** is the default on a server without Secret Service. OpenModelBridge writes `~/.local/share/openmodelbridge/credentials.enc` with mode `0600` using an atomic replacement. Both destinations store the same encrypted records. The passphrase stays out of the file and keyring.

A protected native process handles the hidden prompt, key derivation and encryption. It uses PBKDF2-HMAC-SHA256 with 600,000 iterations and a random salt to protect a random master key. AES-256-GCM protects individual keys and authenticates the provider route and destination. The master key stays in locked memory until the gateway stops. Disconnect removes the saved entry. Disable keeps it.

Older plaintext keyring entries stay pending. Secret Service and its helper cannot prove that all copies stay in locked memory. OpenModelBridge leaves the original items intact and defers migration on every swap configuration. New encrypted connections can use the existing keyring while migration is pending. An explicit disconnect still forgets the selected item.

If the first vault write fails, retry the connection in `omb`. OpenModelBridge keeps the selected backend and checks whether the encrypted envelope was committed. A committed envelope requires its original passphrase. A confirmed missing initial envelope can be created again. An unavailable backend, damaged envelope or missing established store blocks access until recovery.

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
- **Swap protection covers OpenModelBridge processes.** The helper disables core dumps and locks existing writable memory and future mappings before handling secrets. It keeps private mTLS identities and authorization headers out of Node and Go. The original assistants, terminal, host, hypervisor, hibernation images and snapshots have their own security boundaries. A compromised provider can reflect content in its response.
- **Linux applies a per-process limit.** Each native helper locks writable and anonymous mappings with `mlock2` and uses `mlockall(MCL_FUTURE | MCL_ONFAULT)` for new mappings. The gateway requires these locks even on hosts with encrypted swap. A failed lock blocks the affected credential path. Later allocation failures can interrupt a request. See the [Linux manual](https://man7.org/linux/man-pages/man2/mlock.2.html) and [validation results](validation/locked-memory.md).
- **Use trusted projects.** Unrestricted hooks, host-capable plugins, MCP servers, bypass modes and arbitrary programs running as your account fall outside the tested protections. The sandbox can limit network-dependent tools. External turns may require manual tool approval even in Auto Mode.
- **Resume the original conversation.** Forks and branches are unsupported. In Claude Code, an unverified session ID, a missing startup hook or a gateway restart before the first turn can block inference. Start a fresh session if the original cannot be verified.
- **Returning to Claude.** The gateway can omit unsigned reasoning from completed external turns in the outgoing copy. Saved history, signed reasoning, visible replies and tool exchanges stay intact. If that would empty a message or change an unfinished tool turn, the request stops. Finish the turn with the previous provider or start a new conversation.

Live tests covered CheaperInference with [Claude Code](validation/readiness/README.md#manual-retest-on-5558b9b) and [Codex](validation/codex/account-keyring.md). Command Code, RouterPlus, Fireworks Nexus and the new integrations have [mock coverage](validation/providers.md). Technical tests do not establish contractual approval for subscription use. See [profile isolation](validation/profiles/README.md) and [recovery checks](validation/preview-recovery.md).

## Removing OpenModelBridge

Close all Claude Code and Codex sessions, including idle ones, and exit setup and any `omb` menus. Run `npx openmodelbridge uninstall` in a separate terminal. For a local archive, repeat its setup command with `uninstall` in place of `setup`.

Routing pauses during review. If a conversation needs migration, turn the integration on and explicitly consent before resuming with Claude. Your next message can send prior context to Anthropic and incur charges. The tool waits for you to type that message and verifies a successful native turn.

- Choose `pending` to keep routing paused or `cancel` to resume normal service.
- If interrupted, rerun the same uninstall command. Unresolved sessions can prevent removal. Keep the routing settings in place until review finishes.
- The uninstaller restores the settings and PATH entries it owns. Both dedicated profiles and their conversations remain on disk, separate from your original history.

## Building from source

In an isolated Linux development environment, use Node.js, npm and Go 1.22 or later, GCC and OpenSSL 3 development headers. Run `npm ci --omit=optional --ignore-scripts` followed by `npm run pack:linux` for a private test archive. The default source build stays inactive. A raw root-level `npm pack` is unsuitable for installation.

The [regression suite](validation/preview-recovery.md) uses disposable TermSquad guests, a pinned Claude Code distribution and synthetic credentials. Use one fresh guest per case. For example, run `termsquad sandbox run --artifact export -- bash qa/run.sh package` from the repository. See the [historical MVP report](mvp.md) for early experiments.
