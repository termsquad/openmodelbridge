# Repeated switches and the private CheaperInference check

Historical evidence for `c80d55c`. The single-request check and its
commands have been retired. Use the [interactive guest](guest.md) for
current validation.

The Linux x64 CLI pin remains 0.180.0. The installed account package
continues to reject Codex activation. Two different checks cover history
and external connectivity. Never use a real account in a loopback test.

## Repeated switches in a disposable loopback guest

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 4 -- bash qa/codex-check.sh confined-repeat
termsquad sandbox run --max-minutes 4 -- bash qa/codex-check.sh confined-probe
```

The first case extends the [confined fork](confinement.md) by selecting
CheaperInference again and finally returning to the first native model.
The second switch into OMB originally failed because the child referenced
older rollouts. The supervisor now retains the IDs verified during this
conversation's handoffs. The bootstrap checks that only this chain is
mounted and that all ancestors are read-only. Only the active child is
writable. Duplicate and empty ancestors fail before launch.

Nine ordered text turns exercise two round trips, five related thread
IDs and four automatic restarts on one PTY. Each resume must show the
previous answer before another turn. Each provider mock checks the
ordered conversation. Both old OMB children must reject subsequent
inference. The original limitations concerning the writable per-conversation
Codex index and its local creator identifiers still apply.

The second case uses a separate lab gateway under network isolation,
one synthetic catalog and a synthetic key. The PTY checks terminal echo,
cancellation and the exact outbound JSON. It verifies the official
app-server accepted the streamed answer and the temporary home disappeared.

## Single-request check for an owner-operated guest

Use a new unprivileged TermSquad Linux x64 guest with no swap, no managed
Codex configuration, Node.js 22.15+ or 24+, npm, Go 1.22+, OpenSSL and
Bubblewrap. Use a clean build home. Stage only project source, manifests
and scripts. Keep the owner terminal private and unrecorded. The operator
must confirm privacy independently of the TTY checks.

Run `bash scripts/prepare-codex-probe.sh` from the guest snapshot.
It binds a private gateway and client to a fresh temporary home, checks
the isolated app-server and its local model list without a key or model
turn and creates a guest-only `omb` shortcut. This command is specific to
the disposable check. It never invokes the Claude installer or changes
a ChatGPT profile. No OpenAI sign-in or API key is needed.

After handoff, the owner runs `omb` in the independent terminal. Enter
`private` only if the terminal is private. The protected Go helper reads
the CheaperInference key with echo off and authenticates a catalog fetch.
An empty key cancels. Selecting a model still requires a separate
`yes` for one paid request. The provider may route the model internally.
The gateway only permits one Codex enrollment and one dispatch, including
on errors. It constructs a fixed text message, caps output at 64 tokens,
uses the requested model lock and excludes tools, conversation history
and Codex instructions. The terminal checks the response in memory.
A failed check can still incur a charge. Never retry automatically.

The script stops its gateway and removes the temporary profile on exit.
Destroy the guest even if the script was interrupted. Report only the
outcome. Do not copy terminal output, keys, profiles or certificates.
This standalone check cannot establish a live ChatGPT-to-provider
transfer, account entitlement or general support for provider models.

## TermSquad evidence

All automated runs below used disposable guests with confirmed cleanup.
The repeated-switch fix is `b66fb7d`, based on `181addd`. Subsequent
rows cover the private check worktree on top of that fix.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `49157dec-8409-4378-af12-5eaeec250590` | 1 | Second external resume rejected with only the direct parent mounted |
| `7b613484-c829-4670-b8e7-7012b0403a44` | 0 | All nine turns and four replays passed with verified ancestors |
| `32d0fcf5-a136-4557-8256-9f9ecd793b5b` | 1 | New probe boundary tests before implementation |
| `7af95572-dd1d-41d3-8c91-fe33decddfec` | 0 | Race-enabled Go suite, lab Codex race checks, formatting and vet |
| `c8f55884-0c77-4c63-be03-8e4c265a7927` | 1 | Temporary guest home rejected |
| `0b0807e5-5dbe-4ae6-bd93-9c65690fe747` | 1 | System account home failed clean-profile check |
| `65c8db75-0faf-4193-809e-7218bdce2bbe` | 1 | Confirmed pre-existing profile directory. Kept build home separate |
| `553732e1-8d93-46b0-99ac-8923a7522d46` | 1 | Lab preflight failed |
| `8e3b92b8-20dd-4a90-9cfa-1b720b8a5ad4` | 1 | Isolated failure to app-server initialization |
| `1d0cc28c-8d7f-4d3e-9572-3cc1c3344448` | 1 | Signed-out private preflight reproduced the initialization failure |
| `f27a4050-66d9-4dba-9fa4-74406963426b` | 1 | Unsupported approval policy. Replaced with granular denials |
| `8ecca4a6-ddd4-453e-a140-e3e236dd9b57` | 0 | Synthetic key, cancellation and one fixed request |
| `5168b764-33fd-454c-ba34-126aff8dfbf8` | 0 | Signed-out private preflight and noninteractive refusal |
| `7eca537a-c668-4618-8921-0895aac0500c` | 0 | Final synthetic probe including empty key, canceled spend, one dispatch and cleanup |
| `9376880d-cb3a-40cb-b13d-be5c98fdd62e` | 0 | Final repeated switch, nine turns and four visible replays |
| `a94155fa-b36f-4749-9b35-e58ccea4b678` | 0 | Private package, offline npx, Claude launcher, setup, locks, recovery, removal and restoration |

The final three jobs tested the source committed as `c80d55c`. Each
reported 47 passing Node tests. The approval policy and empty-input
checks are exercised in the guest. The app-server's auxiliary reads for
rate limits and workspace messages still lack mock data. None of these
results include a real provider request.
