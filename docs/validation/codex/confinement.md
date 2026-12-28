# Private Codex transport and shared provider controls

These Linux x64 experiments use the official Codex CLI 0.180.0, a lab
gateway and synthetic credentials. Only the guest loopback is available
during the tests. The [real sign-in check](auth.md) was a separate run.
The account package still blocks Codex integration.

## Reproduce

Run each case in a fresh disposable guest. Never reuse a signed-in profile.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 4 -- bash qa/codex-check.sh confined
termsquad sandbox run --max-minutes 4 -- bash qa/codex-check.sh confined-fork
```

The [terminal driver](../../../qa/codex_omb.py) stages lab installation
metadata, the compiled management command and an empty Claude profile.
It runs `omb` in a separate PTY and chooses each provider by code, number,
name or alias. It verifies terminal echo is off during each key prompt.
The resulting Claude picker settings and the Codex catalog projection
must agree. Canceling a disable preserves access. Confirming it removes
the row. Enabling restores it without requesting another key. Disconnect
also requires confirmation. Management must cause no inference. These
checks do not start Claude Code or exercise the installer.

## External requests

The [Linux launcher](../../../cli/codex-linux.ts) runs the external
app-server in separate network and PID namespaces. A bootstrap process
passes a bound loopback socket over inherited IPC to the trusted observer,
then replaces itself with the original app-server. The [relay](../../../cli/codex-relay.ts)
accepts only a JSON Responses POST for the current external turn and
thread. It rejects account headers, rebuilds outgoing headers, uses the
inference certificate over TLS 1.3 and streams the response. The host
fixture rejects requests reaching its old HTTP relay. The external
app-server has no mount of the gateway directory or default profile.

In `confined`, a workspace tool edits a test file and checks that private
files and both inference ports are inaccessible. The TUI must display the
first paragraph before the mock completes the response. Canceling the
picker, declining transfer, attempting a turn after refusal and switching
back are checked on one external thread. A refused turn never reaches a
provider. The first turn uses two requests because it includes a tool.

## Crossing the native boundary

In `confined-fork` the [supervisor](../../../qa/codex_fork.py) runs seven
turns in one terminal. The native picker shows two synthetic OpenAI
models and four external rows. The route is OpenAI A → CheaperInference
→ Command Code → RouterPlus → Fireworks Nexus → OpenAI B → OpenAI A.
The mocks compare the complete sequence of visible user and assistant
markers at each turn. The two boundary crossings use the [confirmed
fork protocol](forks.md), with three thread IDs and two client restarts.
The supervisor checks the previous answer on screen before typing again.
The old external thread must reject inference after handoff.

Codex creates its own index in a new directory for this conversation
before the first turn. Each profile has its own log directory. The
external namespace maps its clean profile to the path expected by Codex.
It mounts only the approved parent rollout read-only and the external
child writable at the absolute paths recorded by Codex. The bootstrap
checks mount permissions before opening the listener. The external
profile retains no rollout copy. Only Codex writes history.

The index is writable and contains conversation data. It is never a
general account index. A check for all literal account markers failed.
Codex keeps the [creator's user and account IDs](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/state/src/model/thread_metadata.rs#L131-L134)
in local thread metadata. Both IDs were present in the state database's
write-ahead log. The official external app-server therefore has access to
these IDs. Tests reject literal token and email markers anywhere in the
index and allow the two IDs only in the pinned state file or its journal.
The external provider mocks reject all of these identifiers, including
the creator IDs, in request headers, paths and bodies. These checks cover
literal fixture values only. They do not prove the absence of encoded
data. Never mount a real account index for this test.

The test only covers an empty guest with a single
conversation and a single round trip. The real CLI's credential storage,
unrelated conversations, concurrent sessions, interrupted handoffs and
repeated crossings still require separate validation. The synthetic
account endpoints do not implement rate limits or workspace messages.
No account quota or provider billing inference follows from these tests.

## Remote evidence

The following TermSquad jobs used the feature worktree based on
`98c7ccb`. All listed guests reported confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `3c8fd344-d50d-4c89-8b68-c5b3cce358ee` | 1 | Missing active external thread gate |
| `1d830064-36f4-4c5d-a033-811dda43b816` | 0 | 26 focused checks |
| `7669c6db-5cfc-43bf-bf62-ef5e07e90c23` | 1 | Hidden prompt worked, guest startup failed |
| `f0eb68be-2bc5-4e76-9063-a5ad7b7e4283` | 1 | Read-only temporary path at thread start |
| `b2b2a765-e0c2-40a7-adba-b6c566075703` | 0 | Initial confined external test with one terminal-connected provider |
| `46a1b0cb-1df1-4450-9963-a0f74a7caee5` | 1 | Empty external profile could not read child |
| `5b6ae21a-3a42-4fad-a168-bbfd5188d59f` | 1 | Child file alone could not resume |
| `32adff8f-0652-4988-b309-071b920dca2b` | 1 | Confirmed missing history |
| `c5a4ca41-2f3a-40ef-b416-ef7848432f56` | 1 | Parent and child resumed without visible reply |
| `953255a1-63fb-404d-9539-94806c357fff` | 1 | Missing reply in paginated turn list |
| `a200b006-946e-4f81-bb95-06d1b5841569` | 1 | Shared conversation index with changed rollout paths rejected |
| `d3e44fdd-4aa0-4f59-9b41-dd86bb44e968` | 0 | Original paths and dedicated index restored both replies |
| `835ec5ae-bd2e-42f5-9790-59b52bae93c6` | 1 | Negative control with matching paths but no shared index lost replay |
| `d17f545b-3a42-4f3a-8f3e-0abc652657c9` | 0 | Four terminal connections, disable and enable, mount checks and round trip |
| `307b20a4-b0f4-403c-99b4-9c4d364e260e` | 0 | Confined external tool, streaming, seven turns, eight requests, refusal and disconnect |
| `49223cbe-80bf-4d10-abb9-5f5feedc6586` | 1 | Broad account marker check stopped before first external turn |
| `d39e7f5e-d853-4512-9449-55778de2bd20` | 1 | Identified creator IDs in the Codex state journal |
| `0b8af05e-b22e-4682-9163-4376940c20a2` | 0 | Confined fork, private file probes, credential checks and seven ordered turns |
| `241480bf-c8e8-424f-b6fb-0b43fad5ae18` | 0 | Original fork-auth regression, seven ordered turns |

The final two jobs tested the source committed as `5d5f7dc`. Both ran
the TypeScript build, all 46 Node tests, the default Go suite, the lab
Codex Go tests and vet. The successful external-only run preceded the
additional mixed-profile checks. The account package, race suite, Claude
CLI and live provider traffic were outside these runs.
