# ![OpenModelBridge by TermSquad — Your open models, in Claude Code and Codex.](https://raw.githubusercontent.com/termsquad/openmodelbridge/05c6cf087b82b2379e89b4eaf4e2e796138d9497/docs/bridge.svg)

[**OpenModelBridge on npm**](https://www.npmjs.com/package/openmodelbridge) · Linux x64 · Claude Code · Codex CLI

Connect a provider once. Pick its models with **`/model`** in Claude Code or Codex. Both assistants share a local gateway and keep their own sign-ins and conversations.

## Install OpenModelBridge

Use a dedicated Linux account with Node.js 22.15+ (22.x) or 24+ and at least one [compatible CLI](https://github.com/termsquad/openmodelbridge/blob/main/docs/guide.md#requirements). For an existing installation, [update in place](https://github.com/termsquad/openmodelbridge/blob/main/docs/updates.md#updating-an-existing-installation) with `omb update`.

```sh
npx openmodelbridge setup
```

1. **Choose your assistants.** If both are available, press Enter for both or use the arrow keys and Space to select one.
2. **Connect a provider.** Choose a number or name, create a shared passphrase on first use and enter your key at the hidden prompt. Press Enter to skip and run `omb` later.
3. **Open a new terminal.** Sign in using the steps below, then type `/model` to switch models.

### Claude Code setup

Run `claude` and sign in when prompted. Use `/model` to switch back to Claude in the same conversation.

### Codex setup

Run `codex login` to sign in with ChatGPT, then run `codex` in a trusted project. Reopen Codex after adding providers. Codex asks before sharing context across separate provider threads. [How switching and resume work](https://github.com/termsquad/openmodelbridge/blob/main/docs/guide.md#switching-models-in-codex).

> **Before you switch**<br>
> The new provider may receive earlier messages, code and tool results. Its usage charges may apply.

## Providers

OpenModelBridge supports [17 external providers](docs/guide.md#connecting-providers) and multiple [OpenAI-compatible endpoints](docs/guide.md#custom-providers). Use `omb` to connect them once for both assistants. Each compatible model appears under its provider’s name. Fireworks Nexus also offers `auto` to choose a model each turn.

The [compatibility matrix](docs/validation/providers.md) identifies which routes have mock coverage and which have been tested with live accounts.

**Never paste API keys into a conversation.** Use `omb` in a private terminal. Keys persist in the Linux keyring or a private encrypted file on servers without a desktop. Run `omb unlock` once after a gateway restart.

## Everyday commands

| Action | Claude Code | Codex |
| --- | --- | --- |
| Switch models | `/model` | `/model` |
| Manage shared providers | `/providers` | `!omb providers` |
| Configure the status line | `/status-line on` or `/status-line off` | `/statusline` |
| Check usage | Read the status line | `!omb status` |

| In your terminal | Action |
| --- | --- |
| `omb` | Connect a provider, edit a custom endpoint, select plan models or replace a key. |
| `omb claude off` · `omb codex off` | Use that assistant’s original profile on the next launch. |
| `omb claude on` · `omb codex on` | Return to its OpenModelBridge profile. |
| `omb unlock` | Unlock all saved provider connections after a restart. |
| `omb update` | Check npm `latest` and confirm the update. |

## Uninstall

Close both assistants and any open `omb` menus.

```sh
npx openmodelbridge uninstall
```

The separate profiles retain your history. If a conversation needs to return to Claude, you decide whether to share its context and write the next message yourself. [How to pause or resume removal](https://github.com/termsquad/openmodelbridge/blob/main/docs/guide.md#removing-openmodelbridge).

---

[User guide](https://github.com/termsquad/openmodelbridge/blob/main/docs/guide.md) · [Security and limits](https://github.com/termsquad/openmodelbridge/blob/main/docs/guide.md#security-and-limits) · [Updates](https://github.com/termsquad/openmodelbridge/blob/main/docs/updates.md) · [Tests](https://github.com/termsquad/openmodelbridge/blob/main/docs/validation/codex/setup.md) · [MIT license](https://github.com/termsquad/openmodelbridge/blob/main/LICENSE)
