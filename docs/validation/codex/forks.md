# Codex provider boundaries and conversation history

**Linux x64 lab, CLI 0.180.0.** The [resume control](README.md) rules out
changing the provider of an existing thread. The official
[thread/fork request](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/schema/typescript/v2/ThreadForkParams.ts#L11-L29)
can create a child using another configured provider. The
[server builds a new configuration](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/src/request_processors/thread_processor.rs#L5992-L6006)
for a fork with explicit overrides.

The two paths keep OpenAI inference separate from OMB. No OpenAI API
key, ChatGPT credential, login or live inference was used. The four
external credentials are synthetic. All destinations are loopback mocks.

## Reproduce

Run in separate disposable guests.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh fork
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh fork-tui
```

## Protocol control

The `fork` case uses the official app-server and its built-in `openai`
provider pointed directly at an unauthenticated local Responses mock.
The fixture requests a fork into `omb` for CheaperInference, continues
on that child through Command Code, RouterPlus and Fireworks, then
forks back into `openai`. It validates each parent, returned provider,
model and new ID. Each destination checks the ordered visible markers
for every user message and prior answer, including the final return.
The controller supplies model choices and grants in this case.

## Terminal control

The interactive OpenAI provider requested sign-in in the clean guest.
The `fork-tui` case uses a separate custom provider named `labnative`
with its own loopback Responses endpoint. Its display label is LabGPT.
No credential is needed for that endpoint. The OMB provider uses the
separate test relay and mTLS gateway described in the [picker report](picker.md).
This separation tests how two provider identities behave without signing in.

The [driver](../../../qa/codex_fork.py) keeps one pseudoterminal open.
It submits six synthetic messages and uses the native `/model` menu five
times. All five labels must be visible each time. The user-facing actions
are selecting a model and confirming the [history transfer](consent.md).
The confirmation warns when a new thread is required.

The observer only accepts the matching form after the effective model
change and settings save. For a provider boundary it stops forwarding
turns and sends the confirmed thread and model to the guest supervisor
over an inherited pipe. After leaving OMB, a direct request against the
old OMB thread must return HTTP 403. The gateway keeps the ID reserved.
The three switches within OMB keep the same child and use the original
prepare and selection checks.

The supervisor requests a fork, verifies its lineage with a fresh
`thread/read`, then starts the official terminal with the child's ID
on the same PTY. The observer checks the parent, child, provider and model
on resume. The driver requires the prior response to be visible before
typing the next marker. Codex manages its own history throughout.
[Remote resume rejects permission overrides](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/startup.rs#L989-L1000),
so the isolated profile supplies the workspace policy and approval setting.

## What remains unverified

The run uses three thread IDs and two client restarts. The synthetic
supervisor retires idle guest processes and regenerates a disposable
configuration between clients. Never run this fixture against a real
profile. A product transition must preserve pending input, avoid
interfering with live sessions, restore settings safely and recover
from an interrupted handoff. The tests cover completed text turns.
They do not establish that reasoning, attachments, unfinished tool
exchanges or larger histories can move safely.

The [gateway authentication rules](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway)
limit ChatGPT sign-in to first-party inference. Native traffic would
need to go directly from Codex to OpenAI. These tests do not establish
credential separation with an actual signed-in account or authorize
real transfers. The installer, launcher and account gateway remain disabled
for Codex.

## Remote evidence, 2026-12-27

The working tree started at `58d15de`. The final three guests used the
code committed as `ca63b7f`. They passed 39 Node tests, the default Go
suite, Codex lab tests and vet. Every listed guest confirmed cleanup.
The signed-out terminal reported JSON-RPC error `-32600` for
`account/workspaceMessages/read` and `account/rateLimits/read`.
These account features were unavailable. All six inference turns completed
in the successful fork runs.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `9596993c-4c74-4e09-9882-ebf17762c58e` | 0 | Three-turn RPC control from OMB to OpenAI and back |
| `ec70db28-f9b6-4f21-8ceb-a421907053f8` | 0 | All five destinations and native return on the tree committed as `a743d3a` |
| `dcf1b4df-8623-405f-ade3-bfa7314913c7` | 1 | Missing observer support for a confirmed fork and matching child |
| `60eb259a-9f7b-4e2f-bd2f-98c6520ce1c2` | 1 | Official OpenAI terminal stopped at sign-in |
| `a95bf301-d349-497c-b25e-e2dde58cf676` | 1 | Two mock providers, first fork succeeded, terminal failed to resume |
| `242ed49f-45da-4cab-bb22-158941ce0363` | 1 | Missing old thread revocation on exit |
| `3e519171-2205-4196-90ed-e8f6b668561a` | 1 | Verified stored child and parent, remote resume still failed |
| `1f7a4d84-a69a-4f6a-a493-cba88f0990be` | 0 | Six RPC turns with old thread revocation |
| `7ac7cc67-e97d-4004-a1c4-750a68dad9a0` | 0 | Formatting, default and Codex lab Go race tests, lab vet |
| `2136d547-0564-4ece-b809-bd80c7a2936a` | 0 | Six interactive turns in one PTY after moving approval settings into the test profile |
| `879a1ff9-909f-42c5-a074-340c578a5ae2` | 0 | Five picker changes, two automatic resumes, previous answer visible twice and HTTP 403 on the old thread |
| `47d66fd2-2d07-4cba-941a-bc223b7ac72f` | 0 | External-only workspace edit, early text and history regression |
| `ce98e7f4-c773-49a7-a533-9b6820cc00dd` | 0 | Fixed-provider picker regression including refusal and recovery |
