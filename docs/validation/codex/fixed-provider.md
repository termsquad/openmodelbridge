# Codex fixed-provider experiment

**Pending execution.** The previous [resume experiment](README.md) measured
provider changes on an existing thread. These probes start a new thread with
`model_provider = "omb"` and keep that provider for all six turns. This follows
the [thread constraint documented by Nexus](https://github.com/fw-ai-external/nexus-cli/blob/e9d7094e446377fe7a81a50a44f7a2c54cdfa7fa/README.md#L351-L355).

Run each case in its own disposable guest after checking quota and active jobs.
The default case repeats the earlier resume control.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh fixed-rpc
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh fixed-tui
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh
```

Both probes install Codex CLI 0.180.0 and create an isolated profile with a
synthetic API key. The catalog contains a simulated GPT entry followed by the
four external IDs from the bridge's mock catalogs. All inference stays on
isolated loopback.

- `fixed-rpc` checks `model/list`, starts one thread and selects models with
  [turn/start](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/schema/typescript/v2/TurnStartParams.ts#L51-L53).
  Each reply and completion must match the thread and turn.
- `fixed-tui` runs one interactive client in a pseudoterminal. It opens
  [the native picker](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/model_popups.rs#L282-L327)
  before each switch, checks all five labels and selects by number. The first
  simulated GPT request supplies the observed thread ID for this case.

The expected destination order is GPT → CheaperInference → Command Code →
RouterPlus → Fireworks Auto → GPT. Each destination checks the selected
model, its credential and all prior synthetic user and assistant markers in
order. A missing reply, different thread, retry or unexpected route fails the
case. Record the guest ID, exit code, observed sequence and cleanup for each
run. A protocol pass alone leaves the picker unverified.

## What remains simulated

The test driver authorizes one expected request at a time. With
`requires_openai_auth = true`, the test relay expects the synthetic OpenAI
header on every turn. It passes that header only to the GPT mock. External
turns go to the Go lab gateway over mTLS with a thread ID and without the
header. The gateway translates Responses to Messages and supplies the
selected provider's key.

The driver enrolls the first external turn and confirms subsequent external
changes through the lab control API. The GPT legs run in the test relay,
outside the gateway's external thread registry. The test therefore cannot
establish production admission, consent, revocation on return to GPT, or
support for ChatGPT sign-in. Account activation remains blocked.
