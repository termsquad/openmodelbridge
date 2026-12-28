# Command history and mixed Codex resume

These Linux x64 runs used the working tree based on `4485793`, Codex
CLI 0.180.0 and synthetic accounts. The [earlier account trial](paired.md)
covered text handoffs. No live account was used to verify these changes.

## What is transferred

The observer requests raw events from the official app-servers and
accepts only a matched `exec_command` call, successful command completion
and string output on the same thread and turn. The original function
arguments, call ID and text output travel in order with the conversation.
The destination receives history through `thread/inject_items`. It never
receives a request to execute the previous tool. The app-server echoes
injected items outside active turns. The observer ignores those echoes.

A failed, unsupported or incomplete command blocks transfer. Unknown
tools, custom patch calls, binary attachments and turns with ambiguous
results remain outside this check. Command output can include file
contents. Review the destination before confirming transfer.

## What survives a restart

OpenModelBridge stores routing metadata, the workspace identifier, item
count and a digest of the transferable history. The profiles retain
Codex's original history. OpenModelBridge reads the selected rollouts
without editing them and verifies the reconstructed sequence before
sharing any part of it. A new turn invalidates the previous checkpoint
until a supported turn completes. Reopening the same thread concurrently
is blocked by a per-thread lock.

Run `codex resume --last` from the original project, or specify the
native thread ID. The official native app-server resumes its own thread.
A fresh, isolated external thread receives prior context only after a
confirmed picker switch. When the latest turns were external, the
launcher asks for permission to append the missing context to ChatGPT.
Declining leaves the saved checkpoint available for a later attempt.

Mixed resume requires an existing native conversation, a signed-in
ChatGPT profile and an available external catalog. The supported history
is limited to 256 projected items and 1 MiB. Individual rollout files
larger than 16 MiB and compacted histories are rejected. Only the
original model-visible content is checked. The native terminal can omit
transferred turns from its scrollback. A command on a resumed session
without verifiable raw events will block the next transfer.

## Repeat the checks

Use disposable guests. The package fixture rewrites origins only inside
the guest and runs the terminal under a loopback-only network namespace.
Never distribute that fixture.

```sh
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh codex-package
termsquad sandbox run --max-minutes 5 -- bash qa/codex-check.sh confined-guest
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh update
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh package
```

## Evidence

| TermSquad job | Exit | Observation |
| --- | ---: | --- |
| `e6c809e0-430a-480f-bd76-786f2c32b773` | 0 | Checked the pinned app-server schema and resume flags |
| `94c0152a-2c17-44f4-846b-63bee23e8892` | 1 | Original observer refused the post-command switch |
| `7876bc20-8bf4-40ab-8f7a-bb6ef056fa0e` | 1 | The mock expected the wrong native model on the sixth turn |
| `4b0b9e5c-5d7a-457c-9451-0a8892846862` | 0 | The resumed model received all five turns although the turn list showed three |
| `59fec574-6467-4f77-b043-22ae35886713`, `06b60fb8-316a-42c6-9b22-e23f5740a737`, `e198f5b7-89c3-4ed1-9b90-5b597081b001` | 1 | Replay notifications were initially mistaken for a second execution |
| `b63bd3c7-f7a5-4e2c-a272-8ed27994c277` | 0 | Commands in both directions. A single append verified that the file edit ran once |
| `c3021c48-d02b-4d59-be83-8065f57400a7`, `5ef85743-6554-466a-a153-ac39801c7543` | 1 | Launcher lacked mixed resume and the history class lacked verification |
| `6cd07b64-642d-4fbd-8571-8562b12247ac`, `4cfc1b4d-345a-48b2-b2eb-c744016297fc` | 2 | TypeScript rejected an untyped lock name |
| `2826f7a9-0f6a-4ba5-9f28-de7b342c3e9f`, `bc4126f6-9fe3-4336-82d2-086bbab4438d` | 1 | Resume needed the read-only thread item listing operation |
| `cf41a6ef-9bdf-4e34-99a3-3f6cdf00d72f`, `4f99d9eb-2e49-4d43-b27a-71dfcba6056b`, `8e9e7691-2320-4292-8fda-aa10084e9e48` | 1 | The terminal did not expose the expected scrollback marker. Later runs checked the actual model input |
| `106c3123-c741-4eeb-8242-7b5aa1145b78`, `22ad87d9-0ab3-40fc-ba27-25b26bc212af`, `95f75fb1-55e1-47a5-9e38-d3cbbdb7690b`, `9841b850-9595-4bb6-b2fe-41fd3ae7fb02`, `c6eb83e8-2029-45d2-a160-b604ed36fd58` | 1 | First resume and another switch passed. Codex inserted workspace context on the next resume. The mismatch blocked transfer |
| `a91a9900-1753-4aa3-87b3-087cce5e487d` | 1 | The CLI did not persist a separate user-message event for each turn |
| `0b433692-719c-41f7-8364-3c21cf1537ab` | 1 | The confined guest did not observe every expected picker label |
| `778b936c-0818-402e-b908-0e686b30193b` | 0 | Update, rollback, protected handoff and plugin validation |
| `52614d62-2bb5-47aa-a281-c32a9c499e75` | 0 | Confined guest passed picker changes, independent toggle, tool round trip and file edit check on rerun |
| `a9d44e71-343c-47ec-a8b5-a8160d02f7c4` | 0 | Instrumented loopback package passed both resume paths and all five provider routes |
| `ebf0b00b-935d-4255-af0d-c0116d8e8190` | 0 | Clean loopback package case, 56 Node tests, both resume commands, one native ID, no repeated edit, decline and retry, five provider routes, private metadata and removal |
| `d8b44e9b-c7b8-43a4-8fb4-1df6e0ec372a` | 0 | Unmodified private package, exact login dispatch, 56 Node tests, Go race tests, vet, profile toggles, removal and verified archive transfer |

TermSquad confirmed deletion for all listed jobs. The private Linux
archive retains version `0.1.0-experimental.9`. Its SHA-256 before and
after transfer was `9eede936e950054e78a80cfa0b7c7869408d4b561630c2fade190c9bb0df8829`.
The loopback fixture was neither exported nor published.
