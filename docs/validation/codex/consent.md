# Codex transfer consent, tools and streaming

**Lab only, Linux x64, Codex CLI 0.180.0.** The official terminal switched
between four loopback providers on one new OMB thread without an OpenAI
credential. It also displayed a confirmation before the gateway allowed
the destination to receive history. This extends the [picker experiment](picker.md).

## Reproduce

Run each case in its own disposable guest from the repository root.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh picker
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh external
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh tools
```

The runner compiles TypeScript, runs the Node tests, the default Go suite,
Codex lab tests and vet, and starts the integration on isolated loopback.
All provider credentials, files and messages are synthetic.

- `picker` exercises a simulated GPT round trip. The original OpenAI
  provider identity never changes on an existing thread. The GPT fixture
  accepts only a fixed synthetic bearer value on a new OMB thread.
- `external` sets `requires_openai_auth = false` in a separate `CODEX_HOME`.
  It starts on CheaperInference, hides GPT, visits Command Code, RouterPlus
  and Fireworks in random order, and returns to CheaperInference. Each turn
  checks the same thread ID, prior visible history and destination key.
  The test rejects OpenAI authorization and account headers at the relay,
  checks for the default profile's synthetic marker and verifies the default
  auth file is unchanged. The separate profile creates no auth file.
- `tools` repeats the external case with an actual workspace edit and
  incremental text delivery. Seven user turns produce eight inference
  requests because the first turn includes a tool call and its result.

## Consent and recovery

After correlating the picker, effective settings and saved default, the
[observer](../../../cli/codex-picker.ts) uses the official
[elicitation protocol](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/common.rs#L2041-L2045)
and [native form](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/bottom_pane/mcp_server_elicitation.rs#L554-L580).
The private transport consumes the reply locally. It adds no MCP tools.
The form identifies the source and destination and warns about messages,
instructions, files and tool results. The default is **Do not share**.
Only **Share context** with the matching single-use ID before the 30-second
deadline can commit the pending route. A late reply cancels the proposal.
The gateway validates the source, destination and thread revision separately.

The driver first cancels the picker. It then selects a destination, verifies
HTTP 403 on a direct probe, accepts the default refusal and probes again.
The TUI has already updated its model setting. The observer stops an
attempted turn locally, tells the user to reselect with `/model` and leaves
the draft in the composer. The driver clears the draft, reselects the
original model and continues. A denied marker at the relay or any upstream
mock fails the test. Each subsequent change requires explicit consent.
The previous route returns HTTP 403 after the final switch.

## Tool and stream checks

The initial read-only profile exposed at least one private fixture path to
a readability check. The probe stopped before reading any private content.
The revised [workspace policy](../../../cli/codex.ts) denies root and
temporary directories, uses the minimal runtime and workspace permissions,
and grants read access to the exact pinned executable for Bubblewrap.
Network access is disabled. See the [Codex permissions guide](https://developers.openai.com/codex/permissions/).

The [probe](../../../qa/codex_tools.py) runs first under `codex sandbox`
and then under the TUI's `exec_command`. Both runs must edit a project file,
fail readability checks for the two gateway keys, the profile configuration
and a synthetic default auth file, and encounter a network permission or
isolation error reaching loopback. Each later provider must receive the
matching tool call and result exactly once in history.

The relay now forwards chunks as they arrive. The mock withholds the
second paragraph and all stop events until the driver observes the first
paragraph in the terminal. The buffered relay failed this check.

## Boundaries

The [OpenAI gateway guide](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway)
limits ChatGPT sign-in to first-party inference. No real login, account
traffic or billing was tested. The mixed GPT case establishes protocol
behavior only. The [resume control](README.md) still rejects changing
the provider of an existing OpenAI thread.

The guest uses a scripted terminal, a synthetic catalog, a test transport
and an HTTP relay that knows the expected requests. The probes cover one
workspace and tool path. They do not establish confinement for arbitrary
projects, plugins, shell configuration or tools. A deployable launcher
still needs authenticated transport, enforced isolation, durable session
bindings, recovery, cancellation, updates and removal. Account activation
remains disabled.

## Remote evidence, 2026-12-27

The first group used the working tree from `4192def` through `17ca192`.
The second group continued through `f882fbc`. The final picker, external
and tools jobs preceded the additional Go regression for shared provider
state. All listed guests confirmed cleanup. A failed job is recorded even
when a later guest passed.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `1380b995-3886-4bef-bae0-fc2fb6744424` | 1 | Missing consent prompt |
| `3f734df5-5136-491e-aac4-6de4dd2d4461` | 1 | Missing gateway cancellation |
| `59dfe56f-3cf9-464b-9a05-9f35e8925ba6` | 1 | Incomplete save sequence in test helper |
| `39b7d897-8b74-43fd-ab58-e686e519f8ee` | 1 | Incomplete save sequence and background build cleanup race |
| `8863b2b6-3749-4e44-92b4-b6dabf13fc0e` | 0 | Native form refusal and five explicit approvals |
| `b824c7e1-15dd-45e2-8e84-e06129aec2a7` | 1 | Missing external-only startup restriction |
| `2af202a0-2667-48f5-8844-b901bb5a2b64` | 0 | External-only profile, seven turns and 34 Node tests |

| Guest | Exit | Observation |
| --- | ---: | --- |
| `3494c42c-b7ad-4ccd-8fb8-c7ae7ba65f44` | 1 | Read-only tool detected readable private fixture |
| `2379da5c-e718-4c15-976e-71689818d08d` | 1 | Missing local denial and expiry recovery |
| `dd4ca5a8-0951-41fe-8373-5128607cefba` | 1 | Expired proposal for disabled destination could not be canceled |
| `c2d238b1-962c-42bb-8f1b-58baf7397343` | 0 | Go formatting, race tests and lab vet |
| `325f451e-7546-4cc6-8232-5294657de2b5` | 1 | Restricted tool could not run, background build cleanup race |
| `8b395706-7677-421e-9d41-c7405a14a9a8` | 1 | Refused draft restored in composer |
| `e6966100-6c60-4f38-81a8-048c56835981` | 1 | Bubblewrap could not start the pinned executable |
| `e3f80710-75cd-4bcd-ba18-82286fac7a2d` | 0 | Local refusal, draft clearing, reselection and five approvals |
| `c40b79b3-afcb-4d47-a5bc-e7010c64647e` | 1 | Executable path validator rejected npm scope |
| `0318c75a-c775-44a7-b323-82b4ea54c33f` | 1 | Network denied at socket creation, before connect |
| `2fc4a54f-edd0-477b-86b8-6cefcdc0028b` | 0 | Preflight, edit, tool history and external return |
| `10c10334-7a42-40fc-8ef0-12de780d2dda` | 1 | Buffered relay prevented early display |
| `a0c1f6d2-b5a6-4354-9f6d-493e9aa7bc10` | 0 | Tools, early text and all four external routes |
| `5bbd1171-31f7-43c1-b3fc-b081a2e8864b` | 0 | Picker, eight turns including simulated GPT return |
| `70c373e1-21c5-4b4d-8d37-13569cf4b752` | 0 | External-only picker, seven turns without OpenAI credentials |
| `4a364238-67f8-4ec8-8e4c-bb5b04f1cb3e` | 0 | Go formatting, default and Codex lab race tests, lab vet. Shared Command Code key, separate client affinity, disable, enable, rotation and disconnect |
| `d84e7e89-f1a3-4b17-ba83-5afbd4b60abb` | 0 | Resume control, external continuity and management |
| `5a286a54-478b-4c09-a100-4b622733bafc` | 0 | Fixed RPC control, six turns |
| `bc652834-3e10-48ed-90b3-4d820a424e5f` | 0 | Fixed TUI control, six turns |
| `5c2a5231-63e8-4154-94ed-ed8a9a54007b` | 0 | Claude Code 2.1.354 providers regression, four external routes, native return, idle speed and zero management inference |

The final Codex cases passed all 36 Node tests. Reproduce the Claude regression
in another clean guest with `termsquad sandbox run --max-minutes 6 -- bash qa/run.sh providers`.
