# Codex local controls and verified handoff

The working tree based on `54de278` was exercised in disposable Linux x64 guests with Codex CLI 0.180.0. All model traffic in these checks used loopback fixtures. The [previous account trial](paired.md) covered text only.

## Scope

- The pinned [command list](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/slash_command.rs) has no `/providers` entry. With an external catalog, the verified TUI can open `!omb providers` and `!omb status` using [its local shell shortcut](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/input_submission.rs). The observer consumes the request, acknowledges the local action and sends a form to the same socket. It never invokes a shell for these shortcuts. The conversation and inference servers receive no command or form answer.
- The [built-in footer](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/bottom_pane/status_line_setup.rs) uses Codex's own counters. The local status form uses the last reported usage on the selected model. A speed sample requires a successful text turn with one usage report, no tool or reasoning items and at least 250 ms between the first and last text deltas. The estimate includes time from turn start until usage. It is not a billing metric.
- The observer verifies completed calls against the matching execution or file change, then transfers original arguments and text output. The gateway translates historical freeform patches to Messages tool history without making a new tool available. Missing, mismatched and unsupported events block crossing.
- Unit coverage includes 300 synthetic turns, transfer boundaries, partial injection failure, digest verification, patch and terminal input pairs, stale confirmations, short streams and cache accounting. These cases do not establish that every actual CLI tool produces verifiable events. A command in a resumed thread can still lack raw events. Automatic compaction and attachments are outside the verified projection.

## Reproduction

```sh
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh codex-package
termsquad sandbox run --max-minutes 5 -- bash qa/codex-check.sh confined-guest
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh update
termsquad sandbox run --max-minutes 6 -- bash qa/run.sh package
```

The private package run also checked login argument dispatch and enabled the Go race detector inside the guest. The update and Codex loopback fixtures must never be distributed.

| Job | Exit | Observation |
| --- | ---: | --- |
| `7edebe22-9c8c-42b2-840f-41593c8e555f` | 1 | The provider form appeared but the next user turn timed out. The original TUI expects a local shell action to finish before draining its input queue. |
| `acd49729-df53-473b-b95f-cee8828eca88` | 0 | Initial package and removal, including independent status and profile preferences. |
| `f838934c-0446-4e1d-b931-5dbd7287ee1b` | 0 | Update, rollback, protected handoff and plugin validation before the local command completion fix. |
| `7de2626d-0dea-4545-9700-eba07ab76e69` | 0 | Confined guest. Local menu, native patch, usage, picker round trip and a single file edit. |
| `bb567da4-fab3-4ec4-ab81-de52b52d78ca` | 0 | Packaged loopback run. Local shortcuts without inference, patch and command transfer, resume by ID and last thread, decline and retry, five routes with one native ID, confirmed disable and removal. |
| `b76507b9-ce45-4aab-8611-2f488887eb21` | 0 | Final private package. Login dispatch, 61 Node tests, Go race tests, vet, status and profile toggles, setup, rollback checks and removal. |

TermSquad confirmed cleanup of all six guests. The final unmodified private Linux archive retains version `0.1.0-experimental.9`. Its SHA-256 before and after transfer was `a457d751b0879d6678e708639ce6cf2c814d0521148a609aeb6bdf45417bd861`. Nothing was published.

The menu and token counts were exercised through the real TUI with synthetic model responses. The tests did not visually verify every footer layout, measure live throughput or demonstrate a running interactive subprocess crossing providers. The complete account trial remains outstanding.
