# Update validation

All runs used disposable Linux x64 TermSquad guests. No real provider credentials, existing Claude profiles, publication tokens or authenticated inference were used. The production package remains unpublished. See the [operator guide](../../updates.md) for the trust boundary and release prerequisites.

## Reproduce

Run from the repository root with a clean snapshot.

```sh
termsquad sandbox run --artifact export -- bash qa/run.sh update
termsquad sandbox run --artifact export -- bash qa/run.sh package
termsquad sandbox run --artifact export -- bash qa/run.sh main
```

The [update fixture](../../../qa/update.py) runs after a real npm install, two setup calls and an incompatible CLI check. The guest builds a disposable variant with the two test origins fixed to loopback. The script runs as an unprivileged user in an empty account home with no external routes. The simulated registry serves local archives derived from the compiled preview. The recovery fixture omits SDK installation from its mock registry manifest so npm never needs to resolve dependencies online. The separate package test installs the complete production dependency set without optional packages. The loopback variant is never exported as a release artifact.

## Results

The [cache test](../../../gateway/update_test.go) launched 20 concurrent calls, recreated the cache reader and advanced its clock across six hours. One lookup occurred during the first interval and another at expiry. SemVer tests include numeric ordering, prereleases, invalid versions and equal versions. The end-to-end fixture ages the cache timestamp instead of waiting six hours.

Job `1e73cb98-16eb-42f1-8d31-eaabd197284f` passed both update commands using Claude Code 2.1.354 and Node 22.24.0.

| Exercise | Observation |
| --- | --- |
| Automatic check and status | Concurrent catalog activity shared the cache. Status retained input and output totals and added the newer-version notice without a registry request. |
| Consent | Non-interactive and Claude tool environments were refused. Declining left the archive undownloaded. |
| Active sessions | Two idle launcher processes remained alive. Update refused to proceed. |
| Invalid download | HTTP failure, SHA-512 mismatch and incompatible protocol preserved the previous version and gateway PID. |
| Health checks | Invalid replacement gateway failed before activation. A deliberately broken installed version command caused the runtime exchange to be reversed. |
| Interruption | Terminating the updater during a stalled download left the old gateway usable. |
| Offline | A failed registry check hid the notice. The signed-out launcher and existing provider state still worked. |
| Approved update | `occ update` moved the installed preview to a simulated 0.2.0. The PID changed and a provider refresh verified the synthetic RAM key. A repeat reported up to date. |
| Recovery | `npx openccmodels@latest update` from an empty directory installed simulated 0.2.1. The provider refresh passed again. |
| Persistence | Byte comparisons covered the original settings, dedicated settings with status disabled, session registry, install metadata, synthetic history and an authentication marker. The launcher and provider command links survived. |

The initial post-exchange negative control in job `7858fc68-1908-4977-8724-745e50d41908` detected a candidate that passed staging but failed to report its version at the permanent path. The current health check now verifies that path before commit.

The expanded rerun `480cb471-9884-4434-b510-8d85e89b23d1` passed the same checks. The inference client certificate could neither check nor apply an update through the control endpoint. No registry request followed either attempt. Starting and cancelling interactive uninstallation after both upgrades kept routing available and preserved the fixture history.

Main suite `6e3771e2-5618-4945-bfe9-55f8786c1787` passed all 13 regression groups and the independent routing gate with mock providers. This suite covers native picker changes, streaming, cancellation, concurrent requests, tool confinement, project settings, gateway restart and pending removal.

Job `d972629b-3a85-49b4-9a30-4d991764b5ff` passed ordinary installation and removal of the private Linux x64 archive with the official registry URL compiled in and external networking disabled. Both the local package path and standalone npx path succeeded. The tested file `openccmodels-0.1.0-experimental.2.tgz` was 2,722,867 bytes. Its SHA-256 was `e7c5dd61db01d430b0e2f62b5ff909ce75159aff1f0f790cf5b03375b339166f`.

Job `09636f18-6760-4757-99fa-befd062cea6c` built the release-shaped archive in a disposable directory, installed it, checked the version and executable, ran channel validation and linted both workflows using actionlint 1.7.7. It never invoked npm publish. OIDC authorization, public registry delivery and real Claude login persistence have not been tested. Synthetic history and identity markers only verify local preservation. The test does not claim recovery of RAM-only credentials after a host crash.
