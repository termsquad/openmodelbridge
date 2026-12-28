# Linux provider key persistence

Working tree based on `e854a4f` on `feat/codex`. The trials used disposable Linux x64 TermSquad guests. No real accounts, production keyrings or paid model endpoints were used. All jobs below reported confirmed cleanup.

Run the following cases from independent, clean guests using `termsquad sandbox run -- bash qa/run.sh CASE`. The keyring case downloads Ubuntu tools before network isolation. It creates a private login keyring on a fresh user bus and mounts an empty account home. The external model endpoints in the two Codex integration cases are loopback fixtures. Do not distribute those builds.

| Case | Job | Exit | Observation |
| --- | --- | --- | --- |
| Keyring prerequisites | `9a2da431-5aea-4211-b7aa-f816d7885d06` | 0 | The guest had no desktop session. |
| Dependency staging | `33c39b97-d136-4e87-9720-239099b83cbd` | 1 | Missing shared libraries. |
| Session bus and GNOME Keyring | `0674a9e3-8259-4fc6-9b57-57ceea6ab508` | 0 | Verified the login collection and synthetic item lookup. |
| First keyring case | `25a752d3-6e35-489f-84c2-c4fe4e995cb4` | 1 | User-owned helper binaries did not qualify. The fixture now preserves package ownership and verifies it. |
| Second keyring case | `6ef096bf-1da6-4823-aede-827d5fb69c4a` | 1 | The gateway restart passed. The headless unlock command alone did not restore availability. The fixture now starts a new login keyring process. |
| Initial package | `69644bf2-84bd-4198-bfcd-29f6e13adf08` | 0 | Private archive, signed-out CLI paths, Go race detector, setup and removal. |
| Update | `5fd87647-c5ac-4365-848b-2164051ff76f` | 0 | The pre-hardening build retained RAM-only keys through the mock update and rollback paths. |
| Keyring | `225502e7-fc9f-4f1b-9251-64324959e425` | 0 | All four stored connections survived a gateway restart, a lock and a new GNOME Keyring login. |
| Final package | `b87813df-e5f1-4a2d-aafc-aef61246198f` | 0 | Signed-out launchers, login dispatch, concurrent setup and restoration, private artifact verification. |
| Codex package without a keyring | `8f7150a8-eabf-4172-8b07-5a95d024bfda` | 0 | All five synthetic routes, mixed history, tools and resume with memory-only external keys. |

## Checks and boundaries

- The keyring guest connected through the hidden `omb` prompt, added Claude to the Codex installation and restarted the gateway. The process ID changed, the Claude picker had all four providers and the state file and control snapshot contained no fixture keys. The login keyring file contained no plaintext fixture markers.
- Locking the collection blocked all four external slots. The management CLI refused replacement before asking for a key and refused disconnect while locked. The fixture started a new GNOME Keyring process, unlocked the same collection and recovered the four entries without entering provider keys. Disabling Fireworks retained its item and removed the Claude picker row. Enabling restored the row. Disconnect removed the item. Reconnecting and uninstalling left zero matching items.
- In the packaged Codex terminal, native and external file commands required both the session bus socket and the login keyring file to be inaccessible. The commands completed and the mixed conversation retained their results across provider switches and resume. This covers those specific tool paths. It does not establish protection from arbitrary host programs running as the same user.
- The final package job included `bash qa/codex-login-dispatch.sh`, 65 Node tests, `go vet` and `go test -race ./...` in the gateway. The final unit regression includes interrupted writes and clears any prior temporary key on an uncertain store. That last failure-path change followed the successful GNOME integration case.
- The private package SHA-256 was `827ec51e40fbd02b044b2f8d66bfc4e999a593fef1491bd5e3aee2e5b6ff8a25` in the guest and after transfer. No release was published.
- The guest restarted both processes separately. It did not reboot an OS or exercise other Secret Service implementations, desktop auto-unlock, a live provider or a real subscription. See [the earlier account report](account.md) for the remaining live Code Mode check.
