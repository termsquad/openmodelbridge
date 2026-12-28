# Codex review and experimental.10 rehearsal

On December 28, 2026, disposable Linux x64 accounts exercised the review changes on top of `07fe6a1`. All package trials used Claude Code 2.1.354 and Codex CLI 0.180.0 where applicable. Only package downloads used the public network. Setup ran in a separate network namespace with synthetic accounts. The [earlier account trial](account-keyring.md) is separate evidence.

## Reproduction

Run `termsquad sandbox run --max-minutes 7 -- bash qa/run.sh CASE` from the repository root with one case per disposable guest. All cases compile TypeScript and run Node tests, Go tests and vet. For the race run, add `-race` to the guest's Go test command. For release staging, substitute `node scripts/pack-linux.mjs --release` for the private pack command and invert only the private flag assertion in the guest. Keep the loopback fixtures inside their guests.

| Case | Result | Job |
| --- | --- | --- |
| Public package inspection | Both npm tags resolved to experimental.9. The published archive matched the expected SHA-256. | `69b7f879-7b83-4fbc-9584-ceb84012e721` |
| codex-package | Killed the outer Node process during resume. An independent process failed to acquire both the maintenance and thread locks. The surviving terminal handled new turns and a switch. A later resume succeeded after exit. | `551ea289-fada-42a9-bcf4-c76071a940fa` |
| keyring | Interrupted Claude registration on a Codex installation, then retried. Exercised GNOME Keyring restart, lock, unlock, disconnect and purge, and the five simulated provider routes. | `2b1b790b-9281-4543-aea6-3e356ff0767b` |
| migration | Installed the public experimental.9 archive, rejected mismatched setup and exercised offline update, removed the old version, installed the private candidate, checked both launchers and retained a profile marker. | `349c606c-b9e5-4711-84a3-dcf61be41d8c` |
| package | Login dispatch, Go race tests, interrupted Codex registration, conflict preservation, uninstall recovery, setup and removal. | `52cc0137-1928-4e1f-b2e8-8a71937c6275` |
| update | Simulated stable offers, busy sessions, rollback, handoff and recovery with a local registry. | `c50dd4de-6845-4a7f-8c60-f9e84c141ad6` |
| Release staging | Repeated migration with the public-format candidate. Checked the version, gateway, Codex scripts, WebSocket runtime and archive contents. | `ffc24dfd-237d-4967-aef4-3194c0b5ef2f` |
| Final keyring | Repeated the packaged mixed conversation and Linux keyring checks with the final code and expanded uncertain-write tests. | `64fe4e7b-be54-4dbc-8820-6feb72668d40` |

All eight jobs exited 0 with confirmed cleanup. The final Node suite had 67 passing tests. Earlier private packaging (`d929a0c6-da81-411c-9351-14eddbe7c000`) and update (`dc0d34c1-7595-4f26-b97d-e82b5a0e195d`) runs also exited 0 with confirmed cleanup before the last recovery and update checks.

Initial regressions reproduced failures in history transfer, credential ownership and Responses translation (`23d6ecf6-29e5-4680-8e10-1d5ed947d7ea`), external-only picker handling (`165c69b1-8082-47be-bc84-6693d6ca9e35`) and secondary setup (`4521a597-9de8-4f87-b2d3-701febc6f06a`). An initial lock fixture relied on the process name and stopped before the assertion (`fb7dea91-7473-48a8-98c9-e98050c5ed64`). These four jobs exited 1 with confirmed cleanup. The revised test verifies the executable via procfs.

The runtime under test is in `a22a9ec`. The two staging paths produced distinct archives. The final private build had SHA-256 `73a7c9ce05f9ec8d2b5f8de45e35ed8f7b9205745f04dae6c4a5192f78df4531`, verified again after export. Release staging had SHA-256 `2046c19266f6c5696e7b14b2ac2917e8a7f576902240c1133595141b952988fc` in the guest. The release workflow must independently verify its own artifact.

## Interpretation

- Mocked Secret Service committed a write and reported failure. The disabled reference survived a restart. Disconnect and purge cleared it. The actual GNOME Keyring test exercised normal operations. It did not induce a helper failure after commit.
- Interrupted turns blocked provider changes in both the paired and external-only paths. Repeated completed tool IDs were remapped in the outbound copy. Duplicate unresolved IDs remained invalid.
- The adapter joins [multiline SSE data](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation) within a 1 MiB bound. External requests default to 8,192 output tokens and respect explicit limits. Text reaching the limit emits [response.incomplete](https://developers.openai.com/api/reference/resources/responses/streaming-events) with reason `max_output_tokens`. Truncated tool calls remain withheld.
- The public experimental.9 archive had SHA-256 `63821420e662c7152c924db7677ffa515b610ad3cbb078b7561d85011ce7088a`. The [migration](../../updates.md#moving-from-experimental9-to-experimental10) exercises removal and setup with a signed-out profile. It does not establish an in-place prerelease update or migration of active conversations. No release, npm publication, OIDC exchange or new paid inference occurred.
