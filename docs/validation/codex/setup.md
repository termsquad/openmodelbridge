# Unified setup validation

The experimental.10 working tree based on `dd4c69f` was tested on December 28, 2026. Setup ran as an unprivileged user in disposable Linux x64 TermSquad guests. The installed CLIs were Claude Code 2.1.354 and Codex CLI 0.180.0. Provider calls went to isolated loopback fixtures. No production profile, real login or paid inference was used.

## Installation matrix

The [interactive package tests](../../../qa/setup.py) exercise the actual installed `npx openmodelbridge setup` command with a PTY.

- With one CLI absent or reporting an incompatible banner, setup explained the failure and installed just the compatible launcher. Both directions passed.
- With both present, both checkboxes started selected. Enter installed both, and arrow keys and Space selected either assistant independently. Cancelling the selector left the application and launchers uninstalled.
- Each first installation in the selection matrix used one provider menu and one hidden key prompt. The terminal had echo disabled and did not print the synthetic key.
- Repeating setup retained the gateway PID and executable inode, provider availability, an existing off preference and a synthetic history marker. The missing assistant could be added in either direction. The Claude picker included the shared CheaperInference catalog.
- A native Claude installation in `~/.local/bin` added after Codex kept its original symlink. A new shell found the managed Claude launcher. Removal restored the startup file and retained the original CLI.
- The package tests also exercise both explicit targets, mutual exclusion with removal and interruption after atomic writes to the second registration. Recovery preserves a conflicting launcher and can proceed after the conflict is resolved. These tests cover the interactive selector and secondary registration. They do not simulate power loss at every first-install filesystem operation.

## Regression runs

Reproduce each named case with `termsquad sandbox run -- bash qa/run.sh CASE` or `termsquad sandbox run -- bash qa/codex-check.sh CASE`. The grouped runs reused dependency preparation with separate directories, profiles and isolated networks for each case. Concurrent account cases used separate runtime mounts. The final package group included TypeScript compilation, 68 Node tests, race-enabled Go tests and vet.

| Job | Cases | Exit |
| --- | --- | --- |
| `4f6f0ff1-f0b4-4ccf-9664-da3acd9e4bd5` | Private archive, standalone npx, explicit installation, lock contention, interruption and removal | 0 |
| `97524522-04a1-4d12-8d21-a78e5f006b4d` | codex-package, setup matrix, all five simulated routes, shared controls and orphaned launcher | 0 |
| `8c710fe1-f71d-415f-8ed9-984561c8d649` | toggle, providers, pair, unsigned, private-check | 0 |
| `d3a52f02-eab8-4bde-9028-d2e68c56a947` | main, launcher, profiles, retirement, routing | 0 |
| `af2114dc-da50-46c4-a90a-84016d102119` | Signed-out login checks, resume, fixed-rpc, fork and paired passed. Ten probes needed a rerun. | 1 |
| `f13c69e9-1311-4656-9fbf-312ac0f0ef58` | fixed-tui, picker, external, tools, confined, fork-tui, fork-auth, confined-fork, confined-repeat, confined-guest | 0 |
| `98ccf59a-fedf-43e3-bbd0-f24c983ffefb` | package, keyring, migration and update | 0 |

The main routing gate, profile release gate and explicit resume checks passed. The deliberately unprotected direct-binary control remained outside the launcher's guarantees.

The initial CLI regression run (`aed5436b-11ab-4d82-ba8c-c7641aee38a2`, exit 1) rejected the new Claude target and lacked automatic discovery in help. The initial Codex batch put executables under a temporary home. The corrected runner used the system account home as the original harness does. The [confined fixture](../../../qa/codex_omb.py) now creates the launcher links required by the existing integrity checks. Production validation remained enabled.

All listed jobs confirmed cleanup. The stable update simulation and the separate public experimental.9 migration exercise different workflows. See [preview migration](../../updates.md#moving-from-experimental9-to-experimental10). No release or publication was performed.
