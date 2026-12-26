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
