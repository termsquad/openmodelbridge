# Linux preview recovery tests

These checks use Claude Code 2.1.354 in disposable TermSquad guests. No real account, package publication or provider inference is required. Start each case from a fresh repository snapshot with `bash qa/run.sh <case>`. The installer and CLI run without administrative rights. The fixture uses guest privileges for the isolated network and synthetic home.

## Reproductions

- Job `1537bf2f-286b-418c-b5ab-17eaa675107e` reproduced a failed picker proposal from a retired model, a count request consuming startup, stale entries after an empty catalog, false positive and false negative SSE completions and an inconsistent cache percentage. With two idle sessions open, uninstall reached the consent prompt.
- Job `262c37a6-8b8b-4ecf-8dcb-7c954b81412c` accepted a package missing `launcher.js`. Job `aafabbcd-80ab-4c6f-8f2a-51ee23517b58` failed to turn the status line back on after a forced exit between the two preference writes.
- In job `6814ea9b-8614-4add-ba8f-9f3a7a39bc1a`, a test-only trace recorded the shared listener's nonblocking flag before and after exec. The flag stayed off after rollback when the child failed to serve. The next accept could block indefinitely. The parent now pauses accepts before passing the file descriptor and restores nonblocking mode before resuming on failure.

## Regression coverage

| Case | Remote job | Observation |
| --- | --- | --- |
| `package` | `19b9a0b0-0239-4ad5-b9f1-c2cc94075696` | Interrupted a preference write, then recovered through the CLI. Killed uninstall after restoring settings and again after unlinking Claude. The same uninstall command finished cleanup. The terminal helper had zero core limits and the isolated Go test verified dumpability was off. |
| `update` | `dd34b957-a273-4f0e-9807-6823a78040c6` | Two idle sessions prevented both update and removal. Concurrent picker and status line changes agreed in both files. Removing either launcher or retirement dependencies failed validation. A child that signalled readiness without serving and a failed post-swap check both rolled back. A queued mutation on the old connection failed at cutover. The successful update preserved all four mock keys. |
| `retirement` | `efa1a5e8-fdb0-4046-85a6-f88c13b4455d` | The off profile blocked migration. After explicit reactivation and consent, the next synthetic user turn completed on the native mock. The original history remained intact. |
| `pair` | `28a96cdb-472e-42cc-bb71-5356bfaab92c` | Selected three synthetic CheaperInference models, cancelled a disconnect, confirmed it while still using the third model, then explicitly selected Sonnet. Both picker events matched and the next turn retained context. |
| `main` | `51bdc913-c787-41d6-aee3-f5a1ee4f24b3` | All 13 regression groups and the independent routing check passed. The fixture covered tool isolation, concurrent requests, streaming, redirects and rejection after loss of RAM keys. |

The private `openmodelbridge-0.1.0-experimental.9.tgz` from the package case has SHA-256 `3b5bae1a22137b2e69e322e5ff36fe96faf9b5b7ea60538cb3dcb218fc7516c5`. The update case uses a separate build bound to a simulated registry.

## Boundaries

- The launcher and provider menu use shared session locks. Uninstall takes an exclusive lock before freezing routing. It temporarily releases it for an authorized migration and must reacquire it before proceeding. A directly invoked original executable outside the managed profile does not participate in this lock.
- A separate [file lock](https://man7.org/linux/man-pages/man2/flock.2.html) serializes preference changes. A private journal records the intended picker or status line field. Recovery accepts the previously installed value or the intended value and rejects conflicting changes. Other settings are read again and preserved.
- After verification, consent and purge, uninstall records a digest of the intended restored profile settings. Recovery can continue after a process interruption without storing a second copy of the user's profile. Tests simulate process termination, not loss of the filesystem or power. Normal RAM-only limitations apply if the gateway itself dies.
- The terminal helper applies zero soft and hard core limits and clears [process dumpability](https://man7.org/linux/man-pages/man2/PR_SET_DUMPABLE.2const.html) before reading input. It shares the gateway's memory policy and sends the key directly over local mTLS. This does not protect against a compromised terminal, administrator or arbitrary same-account code.
- A token count checks the authorized provider without persisting a selection. An empty complete catalog clears removed models. A missing data array or failed page leaves the previous catalog stale. Migration checks complete SSE events with LF, CRLF or CR, optional spaces and multiline JSON. Events over 1 MiB fail verification. A successful native turn still requires the separate transcript checks.

## Follow-up to the experimental.9 review

Scope is limited to the launch lock, interrupted final cleanup and concurrent setup and uninstall. Findings 1 and 2 remain accepted and unchanged. The package version stays private and unchanged. Use the job ID and digest to distinguish local builds.

### Reproductions and fixes

- On the original code at `b9c1afc`, job `356fc5c3-2bf2-4875-8bc3-85a09c3534f7` recorded the version probe running under an exclusive session lock. It also reached removal consent while setup was waiting for a provider choice. The regression run stopped at the concurrency case.
- On the same baseline, job `c36911df-41f6-4b00-a7e9-b6b693e8068c` killed uninstall immediately before the final `rmdir`. Uninstall then returned success without removing the empty directory. Setup refused it.
- A descriptor probe in job `c0acf2e4-e014-4c9a-a1d8-db1fe5d8e584` showed that the session lock did not survive Node's `process.execve` on the tested runtime. The launcher now acquires the shared lock with `flock -F` before reading the mode, recovering preferences or calling the original CLI. Bash holds that lock while Node prepares the command, checks the child exit status and replaces itself with Claude. Arguments travel through an anonymous pipe as NUL-delimited data. There is no resident shell or temporary argument file.
- Setup and uninstall take the same exclusive maintenance lock on the dedicated profile directory. This inode survives deletion of the application directory. During an authorized migration, only the session lock is released. The maintenance lock stays held.
- The final cleanup moves the existing clean checkpoint into the retained profile before unlinking the session lock. The same uninstall command can finish removing the empty directory or clear the checkpoint if the directory is already gone. Setup refuses a pending removal. Recovery requires the original package and a filesystem that supports atomic rename between the two sibling directories. It does not infer ownership of unmarked directories left by older builds.

### Remote verification

Run the cases listed below with `bash qa/run.sh <case>` in separate TermSquad guests. All use the pinned Claude Code distribution and synthetic data on loopback. The package tests inject process termination through a test-only Node preload. They exercise process interruption on a live filesystem.

| Case | Remote job | Observation |
| --- | --- | --- |
| `main` | `0b3d0ad0-eb6d-4962-bdeb-9c0d7b2640a3` | All 13 groups and the independent routing check passed. |
| `launcher` | `dab2b18d-96b4-4980-9935-e3f0de86ae7b` | All seven checks passed, including the negative control. Deliberately invoking the original executable with the shared profile still reached the alternate mock (`outside_launcher_safe=false`). |
| `retirement` | `fa8e5a87-c6a5-4cc6-9bb0-2dbd17a8c52c` | Migration waited for the user's next turn, preserved the transcript prefix, reached the native mock and removed the application. |
| `profiles` | `bd30cc78-f8ef-433c-94f2-e10ee10014bc` | Normal resume stayed isolated. Forks, branches, background children and missing startup authorization were blocked. |
| `pair` | `64e3bd6a-ea87-4a31-be46-d43c04021e56` | A picker change back to Claude after disconnect preserved the mock conversation. |
| `providers` | `e0b5e8e6-3318-4509-92d7-d0a583102954` | All four external mock routes, return to Claude and idle speed display passed. |
| `package` | `74262fa7-a44e-41b4-8bb3-d6d5576cb05d` | The exclusive lock prevented both preference recovery and the version probe. The probe and final executable both observed the shared lock. Empty, multiline and shell-like arguments stayed literal. Both setup/uninstall orders rejected the competing operation. |
| `update` | `c144be76-f122-4fc6-bc3f-943a2ce052ec` | Two idle launchers blocked upgrade and uninstall. Mock registry, rollback, recovery and plugin replacement checks passed. |

The package run interrupted the same uninstall after restoring settings, unlinking the launcher, deleting `install.json`, deleting `sessions.lock`, immediately before `rmdir` and immediately after it. Setup refused all four late checkpoints. Retrying uninstall finished removal, repeating it succeeded and a subsequent archive install worked. The stock settings stayed byte-identical.

All eight documented cases passed with confirmed guest cleanup. The runs included 19 Node tests against the compiled TypeScript, Go tests and `go vet`. The private package case produced SHA-256 `5cf47415ece3513379f847ef7defbc71bf95de17e88e3c1e249da1edc074209e`. Nothing was published.
