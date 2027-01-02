# Linux credential protection

The 0.2.1 development branch uses a native OpenSSL helper for credential handling. The Go gateway owns routing and public metadata. The tests below used synthetic credentials in disposable Linux x64 TermSquad guests. No real login, provider account or inference credits were used.

## Reproduction

Run each case in a fresh guest from the repository root.

```sh
termsquad sandbox run -- bash qa/run.sh protected
termsquad sandbox run -- bash qa/run.sh blocked
termsquad sandbox run -- bash qa/run.sh package
termsquad sandbox run -- bash qa/run.sh keyring
termsquad sandbox run -- bash qa/run.sh update
termsquad sandbox run -- bash qa/run.sh migration 0.2.0
termsquad sandbox run -- bash qa/run.sh main
termsquad sandbox run -- bash qa/run.sh providers
```

The account fixtures replace provider and registry origins inside the guest only. They never produce distributable artifacts. The protected case checks the file format, privacy of terminal entry, role separation, restart and disconnection. The blocked case sets the process limit to zero. The native tests exercise writable mapping locks, anonymous future allocations, TLS 1.3 and authenticated encryption.

## Observations

The guests had an 8 MiB unprivileged lock limit and no active swap. The dynamic OpenSSL build mapped 8,588 KiB before processing a request. Whole-process locking failed with `ENOMEM`. Locking all future mappings and the existing writable and anonymous regions succeeded. The executable and read-only library pages are backed by files.

| Case | TermSquad job | Result |
| --- | --- | --- |
| Dynamic helper startup | `e854f221-4955-487e-9005-3c01974d0dd0` | Exit 1. Initial whole-process lock exceeded the limit. |
| Protected file and provider routes | `3d779f08-0c1a-412d-bf34-c94f013811cd` | Exit 0. The broker reported 784 KiB locked and 6,544 KiB RSS. Ten synthetic requests had a median elapsed time of 58.73 ms. |
| Locked memory denied | `62af353a-2a4e-449c-a40b-af01f15c77ed` | Exit 0. Setup and status worked without an identity, listener or credential prompt. |
| Account package | `3bcc1a24-5274-4e14-b452-f719d821199c` | Exit 0. Setup, preferences, launch locks, restoration and Codex registration passed. |
| Secret Service and Codex | `d4826822-f083-4e7f-bdc8-f11de289549c` | Exit 0. Four shared providers, restart, unlock, mixed history, tools and removal passed. |
| Go race detector and vet | `cd719be7-41ec-4f7b-b3bb-8df315877b2a` | Exit 0. Both checks passed on the development tree before the renewal change. |
| Update | `098a2bbb-c53f-4656-9896-5b59fa3a0fd5` | Exit 1. Credential transfer, rollback and old-client fencing passed. The Claude session hook failed during the final plugin check. |

These jobs used development snapshots before commit `94d13e1`. Subsequent runs on development snapshots based on that commit covered the following cases.

| Case | TermSquad job | Result |
| --- | --- | --- |
| Accelerated identity renewal | `dd578708-8ad0-4899-96de-d88cd1cdd89f` | Exit 0. A guest-only 20-second interval triggered an idle rotation. The PID and certificate changed and the authenticated catalog remained available. |
| Stopped 0.2.0 recovery | `07328bc6-6435-44ab-946f-8ffa2a610b4c` | Exit 0. The official npm archive passed its SHA-512 check. Declining retained all three private identity files. After confirmation the new gateway activated and migrated the keyring item using one passphrase. |
| Update and rollback | `98d004e6-2178-4ac7-a3c8-f095cbc4094f` | Exit 0. The authenticated response drained before the old gateway exited. The test covered failed candidates, preserved unlock state, concurrent mutations, recovery from version drift and both plugin menus. |
| Go race detector and vet | `271d23df-a8ce-4076-9bf9-6467c517876a` | Exit 0. Checked the worker limit, update response and storage selection changes. |
| Secret Service and Codex | `c31c16df-27c4-4ac9-a6a4-cb29855409dc` | Exit 0. Locked keyring, renewed login, individual deletion, mixed history, tools and removal passed. |
| Codex tools | `5c20aad7-25bd-4762-af4f-516ccd548bc3` | Exit 0. The workspace policy hid the credential file and identity sockets. The isolated tool edited its workspace and all four external routes worked. |
| Claude relay descriptor | `82d70fc8-6227-4e61-81e9-8830f218d930` | Exit 1. The nonblocking socket from the launcher caused the TLS handshake to fail. |
| Protected relay and restart | `deba0af6-f957-4364-bb5d-75463f4f8e5e` | Exit 0. After the descriptor fix the native relay accepted TLS from a synthetic client. Ten requests had a median elapsed time of 57.36 ms. The broker reported 784 KiB locked and 6,540 KiB RSS. |
| Claude routing and timing | `ae1ad952-330c-4dfd-a0bd-7c26a7fe9795` | Exit 1. The fixture supplied conflicting credentials and the helper rejected the requests. The independent load generator, streaming, redirect and cancellation checks ran. |
| Subscription header | `d03b8bf3-0d45-4300-bda2-a8f62e827200` | Exit 0. A focused Claude print-mode run with a single synthetic bearer reached the native mock through the private namespace. |

The following runs used the source tree committed as `fb60d2c`.

| Case | TermSquad job | Result |
| --- | --- | --- |
| Protected helper | `2fd6f21d-7675-440c-9ac1-a941a9d0a80c` | Exit 0. The relay rejected conflicting authorization before dispatch. Direct same-UID socket access failed. Restart, unlock and disconnect passed. The broker used 784 KiB locked and 6,552 KiB RSS. The median for ten requests was 67.19 ms. |
| Zero lock limit | `b4e48ca0-8f88-4ff7-af02-f406321a239d` | Exit 0. Setup and status worked. Credential handling remained unavailable. |
| Claude integration | `a9148deb-1ba9-4c8d-a208-5151c290d886` | Exit 0. All checks and the routing gate passed. The confined tools could not access the identity sockets, read protected settings or reach the gateway. Native and external conversations, parallel calls, cancellation, redirect refusal and restart passed. |
| Published 0.2.0 recovery | `2f065b74-1a17-4286-8391-0b543e1b9aa4` | Exit 0. Stopped gateway recovery and legacy keyring migration passed again with the migration guard. |
| Full update | `1e3037bc-3f78-4b0c-bacb-1a2a8fc107c0` | Exit 0. The installed updater preserved provider access after handoff and rollback. Both the old and new plugin menus ran. |
| Claude provider switching | `eeff85da-b185-40e5-a1fd-630ac2dc8f78` | Exit 0. Six turns covered native Claude, all four external mock providers and a return to the native model. The picker, credentials and idle throughput checks passed. |
| Account package | `a6bf8ec7-4116-4d7e-b94a-d3ab21623819` | Exit 0. Offline npx, repeated setup, launch locks, the protected prompt, interrupted removal, restoration and Codex registration passed. |

All reported confirmed cleanup. In the successful Claude integration job, four concurrent clients sent 400 synthetic requests. The direct mock returned the first byte in a median of 3.88 ms. The protected gateway took 59.83 ms and used 13.00 MiB RSS after the run. The gateway opened one connection per request. These figures exclude the assistants and transient workers. The direct mock is a local baseline, with no comparison against 0.2.0 or a live provider.

## Limits

The available guests lacked zram, disk swap and verified encrypted swap. Those configurations require separate runs against preconfigured guests. The harness must never activate, resize or disable host swap. A gateway restart exercises persistence across process loss. A full system reboot, memory pressure and long-running certificate renewal need independent validation.

The tested protections apply to OpenModelBridge processes. The original assistants, user terminal, host, hypervisor, hibernation and VM snapshots have separate security boundaries. The same-user tests cover the supported confined project tools and direct socket checks. They do not establish protection from arbitrary unconfined software running as the same account.
