# Observing the native Codex picker

Codex CLI 0.180.0 can switch destinations in a new OMB thread without a
script supplying the switch commands. The [earlier tests](fixed-provider.md)
used scripted control events. This experiment derives them from the official
TUI and app-server on Linux x64. Account activation remains blocked.

## Reproduce

Run in a disposable guest. All inference is simulated on isolated loopback.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh picker
```

The guest installs `ws@8.18.3` for the test transport only. The driver
launches the pinned native executable with `--remote unix://PATH` and checks
the connected PID and UID against the child using Linux `SO_PEERCRED`. It
unlinks the private socket and passes that single connection to the
[test transport](../../../qa/codex_picker.mjs). The transport starts the
same executable as an app-server on private stdio. It serializes messages
in both directions through the [observer](../../../cli/codex-picker.ts).
The HTTP relay still checks the expected destination and synthetic
credentials. It supplies no control events in this case.

The driver selects a random permutation of the four external providers
without sending that order to the observer. It opens the native menu,
cancels once, then selects each provider and finally GPT. The first two
turns must both use GPT. All seven turns must preserve the same conversation
ID and the preceding visible markers. The rollout filename serves only as a
cross-check. The temporary title request is refused independently.

## Evidence required for a switch

1. A successful non-ephemeral `thread/start` for OMB and the lab GPT model
   establishes the thread through the gateway's control identity.
2. A fresh `model/list` after startup must expose the requested destination.
   A turn consumes the list. An active turn prevents a new proposal.
3. The [TUI settings request](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/thread_settings.rs#L79-L96)
   must name that thread and the same model in both model fields. The
   observer sends `codex-prepare` before forwarding the request.
4. The observer correlates the successful reply, the optional separate
   effort update and the effective `thread/settings/updated` notification.
   [Replies and notifications have different meanings](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/README.md#L859).
   The notification may arrive before the reply.
5. The [default selection write](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/model_defaults.rs#L32-L75)
   must save the same model and reasoning effort setting successfully,
   without an override. Only then can `codex-selection` complete the
   gateway's pending proposal. The catalog and proposal each expire after
   30 seconds. A failed transaction closes the test channel.

## Limits

These are correlated settings operations. Codex does not label these
messages with the initiating keystroke. The run demonstrates the sequence
for the default picker and cannot distinguish another TUI action that
produces all the same messages. A trusted user gesture or explicit terminal
confirmation remains necessary before enabling real transfers. Session-only
changes, resume, forks and multiple foreground threads are outside this case.
The WebSocket transport handles conversation data in memory and has only
been exercised in the isolated guest. No real login, keys or provider calls
were used. Tool confinement and the installed launcher remain unverified.

## Remote evidence, 2026-12-27

The working tree started at `ca70144`. The final three jobs used the code
committed as `047e4d5`. All guests confirmed cleanup. The final picker job
passed TypeScript compilation, 31 Node tests, the default Go suite, the Go
Codex lab tests and vet. It observed one admission and five pairs of control
operations. After cancellation the gateway refused four direct external
probes with HTTP 403. The last external route also returned 403 after the
return to GPT. No denied request reached an upstream mock.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `391ac56d-9051-4a62-a373-0026b43c981b` | 1 | Observed selection messages. First external turn refused without a control grant |
| `7122e5e0-20fe-4761-9ef4-452e3e609531` | 1 | Observer module missing before implementation |
| `da86f7a4-6400-4158-aa3e-6246d4d686c3` | 0 | Three initial observer tests passed |
| `df74b69a-a7f9-418d-8d04-3d3f07640146` | 0 | First automatic picker run, GPT → GPT → FW → CI → RP → CC → GPT |
| `10fb512d-8cac-445e-b1f2-86b3dae2f615` | 1 | Two new negative tests failed on active turns and repeated receipts |
| `dbb5cae4-0a8a-4d4d-a0d6-c633d8145826` | 0 | Hardened observer, GPT → GPT → RP → FW → CC → CI → GPT |
| `db116cae-f7a8-4e19-9a38-0efb6384f070` | 0 | Final picker, GPT → GPT → RP → CI → CC → FW → GPT |
| `d17bf56d-6799-41da-99c1-408abcaf3b8d` | 0 | Original scripted terminal control |
| `9b8f399d-8c2d-41bd-b336-c2d6d1e4a191` | 0 | Original scripted RPC control |
