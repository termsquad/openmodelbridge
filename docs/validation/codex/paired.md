# One terminal with two provider-bound Codex threads

On 2026-12-28 a disposable Linux x64 guest ran Codex CLI 0.180.0
with a ChatGPT subscription and a CheaperInference account. The same
terminal process survived two model switches. Each provider retained
its own thread ID. The [resume restriction](README.md) still applies.

## What crossed the boundary

The official app-server's generated experimental schema describes
`thread/inject_items` as appending items to model-visible history.
After a completed text turn, the trial sent the destination thread
the user message as `input_text` and the actual assistant reply as
`output_text`, in order. The next prompt omitted the values under test.
The supervisor checked the turn IDs, completion status and answers in
memory. It never edited a rollout or mounted a shared conversation index.

Both routes ran on the guest. The native app-server used the built-in
OpenAI provider and an ephemeral thread. The external server ran behind
the [isolated transport](confinement.md) and the existing OMB gateway.
It had no mount of the ChatGPT profile. No OpenAI API key was required.
These checks do not establish which infrastructure a provider uses
internally or how it bills a request.

## Live observations

TermSquad job `8cdaf195-262e-4b67-a6f5-f425a60b9deb` used `4c799fc`
with the guest login fix in `184a60f`. The owner authenticated both
accounts and authorized live inference with synthetic inputs. Discovery
returned nine visible native models and 327 eligible CheaperInference
rows. Only the native default and `deepseek-v3.1` participated.

| Test | Result |
| --- | --- |
| App-server calls | ChatGPT received a random ticket and invented a codename. DeepSeek recalled the name and added five digits. The original ChatGPT thread returned the exact ticket and digits together. |
| One official TUI | The test reversed the route. DeepSeek received a new ticket and supplied the codename. ChatGPT recalled it and added five digits. DeepSeek returned the correct ticket and digits. Both switches used the native `/model` menu and a context confirmation. |

The temporary test driver presented two verified rows, mapped events
from the companion thread to the open terminal conversation and accepted
the transfer prompts for this authorized test. It checked the effective
provider and model after each selection. On the way to ChatGPT the CLI
saved the choice in the disposable external profile. On return the CLI
reported a session-only change and sent no configuration write. The
driver checked both the settings acknowledgment and the matching
settings notification, plus the session-only indicator in the terminal.

Early setup attempts failed on unsupported thread options, a missing
RPC parameter and picker synchronization. Three live terminal attempts
stopped at an auxiliary thread request after starting the first turn.
The final driver refused auxiliary requests separately, then completed
the three foreground turns and closed cleanly. The number of billed
requests is unknown. Both accounts still reported connected afterward.
The guest exited with code 0 and confirmed deletion.

## Repeat the protocol check

Run the isolated case in a fresh guest without credentials.

```sh
termsquad sandbox run --max-minutes 5 -- bash qa/codex-check.sh paired
```

The [paired fixture](../../../qa/codex.py) uses two app-servers and
local mocks. It checks every request for the ordered user and assistant
markers, the expected provider and the original thread ID. It checks
the synthetic account profile and rejects credential markers at the
external mock. It covers the RPC mechanism only. The live terminal
driver was confined to the disposable guest.

Both automated runs used the worktree based on `184a60f`. They
passed 48 Node tests, the Go checks and vet, and confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `ac4bb2f3-38ce-458d-8a83-1c63b03485c2` | 0 | Five ordered turns, four transfers, two stable IDs, synthetic account unchanged |
| `08bd1400-bd66-4fa1-8b02-bb99bb4116cc` | 0 | Direct provider change on resume rejected. All four external routes still worked |

The installed launcher still lacks this mixed picker. Open questions
include recovery after interruption, replay after reopening the CLI,
declined transfers, tool exchanges, reasoning and attachments. A
model-visible history update alone does not establish that Codex
can restore a combined transcript from disk.
