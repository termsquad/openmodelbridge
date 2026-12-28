# Codex CLI 0.180.0 compatibility experiment

**Account activation remains blocked.** On Linux x64, the official app-server rejected
`thread/resume` with JSON-RPC error `-32600` when asked to resume an OpenAI thread
with `modelProvider: "omb"`. The error explicitly disallowed that provider change.
The client sent no inference to the external route for that attempt. A separate
terminal confirmation cannot change this protocol behavior.

The [pinned thread resume schema](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/schema/typescript/v2/ThreadResumeParams.ts)
accepts a provider field. The [turn start schema](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/schema/typescript/v2/TurnStartParams.ts)
accepts a model. Neither establishes that an existing thread can migrate. Keep
the original provider identity and saved history intact. The
[ChatGPT gateway instructions](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway)
limit ChatGPT sign-in to first-party inference.

## What the fixture measures

Run in a fresh remote guest from the repository root.

```sh
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh
```

The runner installs pinned Codex, builds the lab gateway, compiles TypeScript,
runs the Node and Go suites and Go vet, then exercises the official executable
with a temporary home. The fixture restricts the integration process to
loopback before starting either client or gateway. All credentials are
synthetic. The native control uses a simulated API key, without ChatGPT login.

1. Complete a native mock turn. Attempt to resume it through OMB and check the
   precise rejection and absence of external dispatch.
2. Start a **separate** thread with OMB as its fixed Codex provider. Resume the
   same ID in fresh app-server processes with the four external model IDs in
   order. Each mock checks its credential and model. Subsequent requests must
   include the first marker, earlier visible output and the new marker.
3. Disable, enable and disconnect Fireworks. Check availability after each
   operation and verify that management caused no further inference.

The Python fixture stands in for a trusted terminal controller. It selects the
models programmatically and drives prepare/selection over the control identity.
A test-only HTTP relay checks the Codex thread header and forwards requests over
mTLS with the inference identity. The original relay buffered output. The
[follow-up](consent.md) streams it in the lab. The Go adapter validates tool
calls before releasing them. Unit tests cover tool conversion and invalid
input. No real shell tool is executed by Codex in this resume test.

The [fixed-provider follow-up](fixed-provider.md) exercises the interactive
picker on a new OMB thread. It preserves the original resume control above.
The [picker observer](picker.md) then replaced scripted switch grants with
correlated messages from the official TUI and app-server in the lab.
The [consent and tool tests](consent.md) add a native confirmation form,
an external-only profile and a restricted workspace edit.
The [fork experiment](forks.md) keeps the native and OMB routes separate
and checks an automatic transition between related threads in one terminal.
The [authentication check](auth.md) exercises the built-in provider with
synthetic ChatGPT data and two native model IDs. In a separate disposable
guest, the owner signed in through the official CLI. One authorized
native turn and a model catalog check succeeded independently of OMB.
The [confined transport checks](confinement.md) use the real `omb` menu
with four synthetic keys and isolate the external app-server during a
round trip through the native picker.
The [repeated handoff](private-check.md) covers a second round trip.
The [interactive guest](guest.md) replaces the earlier single-request
check with the regular `omb` provider menu and the official Codex TUI.
The [paired thread trial](paired.md) kept one terminal open across
live CheaperInference and ChatGPT turns using two separate threads.
The mixed terminal driver was experimental and is outside the package.

## Remaining activation criteria

- A mixed profile would need a supported same-thread round trip between
  native and external inference, including a safe return to OpenAI.
- Validate the consent and isolation boundaries outside the synthetic fixture,
  status fields, streaming latency and cancellation. The current model list
  is a projection of the Messages catalogs for the test controller.
- Validate the private transport beyond the single-conversation guest.
  Keep control credentials unreachable from tools. Verify index isolation
  and interrupted handoffs. The lab registry is independent of Claude
  and deliberately loses its grants on restart.
- Validate a reversible installer, persistent session bindings, updates and
  retirement for each client and both together. Until then, the account
  build exposes neither the Responses endpoint nor the Codex control actions.
  No Codex launcher or profile is installed.

## Remote evidence, 2026-12-27

All jobs used the feature worktree based on `051c7bd`. The table includes
failed experiments. Every listed guest reported confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `6df98286-0c57-4c10-b7c1-8e6286f40064` | 0 | Pinned banner and generated app-server types |
| `4a15f23a-5c51-4d0d-9570-d3b5c5ccd218` | 1 | First cross-provider resume rejected |
| `df9f4687-66b6-4fd6-89e3-3edb5d3394d9` | 1 | Same-provider control retained markers. Original cross-provider assertion failed |
| `7808da55-1c50-48f4-a8d2-cb4b76a16f6a` | 1 | Missing CLI module, explicit provider rejection and fixture shutdown timeout |
| `e7f05f69-45c5-4d15-8422-c33e391a0111` | 1 | Go regressions before implementing the adapter |
| `c620367e-14c4-4aee-be20-c5935f706d0f` | 1 | 22/23 Node tests passed before updating menu confirmation coverage |
| `18172143-cf74-4898-bcf0-70d1f60f78e5` | 1 | First external turn succeeded. Resumed developer instructions rejected |
| `c0e13f6d-d2ac-4044-8e8c-cde1868e3856` | 0 | 23 Node tests, Go tests, vet, native rejection and four external turns on one external thread. Management checks passed |
| `cdcd8477-1493-42b2-95db-b2782e1cf648` | 1 | Reproduced early tool delivery, incomplete items and interleaved calls |
| `d7061d85-0752-4dc0-b3eb-ed61e9ab6211` | 6 | DNS failure during guest bootstrap before the repeat integration check |
| `c6650d1a-17eb-4268-b8ff-574a93a93d81` | 0 | Final TypeScript compile, 23/23 Node tests, Go tests including all three regressions, gofmt check and vet |

The final source tree before this report was `44b3da1408d31e88b4e2c80950db560d11c7223b`.
The successful integration job preceded the stricter tool handling and revised
confirmation text. Remote quota ran out before a second integrated pass, the
race-enabled suite and the interactive Claude regressions. These remain unverified.
