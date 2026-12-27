# Codex fixed-provider experiment

**Both probes passed with simulated inference.** The previous [resume experiment](README.md) measured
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
termsquad sandbox run --max-minutes 6 -- bash qa/run.sh providers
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
  before each switch, checks all five labels and selects by number. The driver
  takes the ID from the single new rollout filename in the empty test profile.
  A request cannot enroll its own thread. The driver reads no transcript.

The expected destination order is GPT → CheaperInference → Command Code →
RouterPlus → Fireworks Auto → GPT. Each destination checks the selected
model, its credential and all prior synthetic user and assistant markers in
order. A missing reply, different conversational thread, retry or unexpected
route fails the case. After the last reply a direct request for Fireworks
must receive HTTP 403 with no additional dispatch.

Codex also requested a [structured title on a temporary thread](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/thread_title.rs#L164-L208).
The relay rejects this request with HTTP 403 before consuming a user turn.
The terminal still completed all six turns. The test allows one such refusal
with a distinct thread ID, no tools and a title schema.

## What remains simulated

The test driver authorizes one expected request at a time. With
`requires_openai_auth = true`, the test relay expects the synthetic OpenAI
header on every turn. All six turns go to the Go lab gateway over mTLS.
Only the mock GPT route accepts the exact synthetic authorization value.
The relay removes the header on external turns. The gateway rejects an
external request that still carries it, translates Responses to Messages
and supplies the selected provider's key.

The driver enrolls the initial GPT turn and supplies both control events
for every switch. These events come from the test script. A production
client still needs a trusted way to verify user consent. Filename discovery
is specific to a fresh lab profile. The run did not test a real ChatGPT
sign-in, concurrent users, tool execution, persistent grants or an installer.
Account activation remains blocked.

## Remote evidence, 2026-12-27

The first three jobs used `a530607`. The remaining jobs used the working
tree leading to `5fb2090`. All listed guests confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `b6465d16-c972-426a-98b9-d2f91d240b42` | 0 | Six RPC turns with GPT handled by the relay |
| `df07063a-71ec-403c-812b-65c19f608d6a` | 1 | Unexpected request after the first terminal turn |
| `8b162e95-79cb-4267-b69e-1e3c80b056ac` | 0 | Original resume control |
| `6779e20a-f6e7-440b-bb36-2b8c623335a6` | 1 | Isolated the extra request to a temporary title thread |
| `2428fd55-a1f5-48cf-a650-3978ad3d15f4` | 0 | Five picker switches after refusing title generation |
| `9e325d0b-3ccf-4002-a7de-1bfd576100f9` | 0 | One rollout filename matched the conversational thread |
| `cc44dd6e-d7b8-4c66-989b-4a257a12b524` | 1 | Regression reproduced missing native startup in Go |
| `a323ee1b-dcca-48c2-91e0-eece9df4c635` | 0 | Go formatting, race-enabled Codex lab tests and default suite, lab vet |
| `43359de0-e270-4838-921f-6da2dd5185b7` | 0 | RPC through Go, all six destinations, previous route refused |
| `f416bfa8-8721-4f2f-b8c0-75bf67307054` | 0 | Native picker through Go, same history and revocation checks |
| `755f7f0a-ff80-409a-8c3f-886249bbf664` | 0 | Original resume and provider management controls still passed |
| `f180ab33-fe0d-40eb-97e3-277e6537b403` | 0 | Claude Code 2.1.354 switched across four mocks and back, including idle speed checks |
| `debdc738-0935-42b4-a84c-a8e4dfa79e0b` | 0 | Final picker repeat including 23 Node tests, default Go tests, lab Codex tests and vet |
