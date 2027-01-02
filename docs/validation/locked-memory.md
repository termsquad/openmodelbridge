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
termsquad sandbox run -- bash qa/run.sh retirement
termsquad sandbox run -- bash qa/run.sh latency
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

## TermSquad VM with active disk swap

On 2027-01-02 the maintainer authorized a targeted run on the current VM. The source revision was `33fe62e`. The VM ran Ubuntu 26.04.1 x64 with Node 22.23.4, an 8 MiB soft and hard `RLIMIT_MEMLOCK` and an active swap file of 12,582,908 KiB. Linux reported 5,602,112 KiB in use at the initial check. The same swap file and size were visible inside the test namespace and after cleanup. No swap configuration changed.

The private 0.2.1 archive was built in TermSquad job `ec3b0c79-4636-47e4-bc36-2ca337a1b01d`. Its SHA-256 was `f146dd71117097a26628641940a86f4d6c42a85be7b5c28c3489fd2cbf8fcdf6`. The published 0.2.0 archive matched the SHA-512 pinned in [the migration fixture](../../qa/package.sh). Both were installed using npm with lifecycle scripts disabled. The comparison guest produced the same archive hashes.

### Installation and isolation

- Bubblewrap supplied a fresh tmpfs home, private PID and network namespaces, loopback only, a clean environment and read-only mounts for the test inputs and system executables. The existing account profiles and project directories were outside the namespace. The host Codex policy remained visible. The test used the pinned Claude Code 2.1.354 and a separate Codex 0.180.0 binary, with a private copy of socat.
- The published 0.2.0 memory check returned 1. Its setup refused swap and left the installation directory and launcher absent. The 0.2.1 packaged memory check returned 0.
- The 0.2.1 setup attempt stopped at the nested Bubblewrap check. A direct probe inside the test namespace confirmed that the stacked AppArmor policy denied the second namespace. A first-level Bubblewrap probe succeeded. This leaves fresh setup on the VM unverified.
- To test the installed runtime, a disposable guest ran the normal 0.2.1 setup as an unprivileged user with a synthetic account at the same home path. Job `7eb4ca8f-0e41-446e-a8b0-d224c7c02f18` exited 127 during its final archive listing because `rg` was unavailable. Setup and archive creation had already completed. The archive contained a clean installation, public certificates and no keys, vault or conversation history. The VM verified the archive members, compared the installed binaries to the packaged binaries and mounted the expected executable paths inside the namespace. Both guest jobs confirmed cleanup.

### Credential lifecycle on the VM

The gateway started under the real swap configuration. The test used a new synthetic OpenAI-compatible provider on loopback with manual model selection. The fixture generated a random API key and a separate passphrase in memory. It checked the hidden prompts, the `0600` file, the encrypted envelope and the absence of both markers in regular files in the test home. The provider required exactly one matching bearer header and checked the selected model. Requests used the installed native client and the gateway's mTLS path.

After five warm-up requests and 40 measured requests the test stopped just the gateway. The next invocation started a new PID with a new service certificate. The route was locked. One `omb unlock` restored an authenticated request with the original API key and byte-identical ciphertext. Disconnect removed the provider's encrypted entry.

During the first authenticated request, four `protected` processes reported 412, 1,076, 1,084 and 1,160 KiB of locked memory. Each reported zero `VmSwap` and zero soft and hard core limits. The [mapping test](../../qa/locked.c) on the same VM checked writable mappings and future anonymous allocations, exercised TLS 1.3, PBKDF2 and a 4 MiB transfer, and reported 1,336 KiB locked. These are process observations under active swap. No artificial memory pressure was applied.

### Performance

The published build could not run on this VM, so both versions were measured sequentially in the same no-swap TermSquad guest, job `796b4454-9853-4b14-8d13-4fd55c92f189`. Each version used an empty home, the same loopback mock, 5 warm-up requests and 40 sequential nonstreaming requests. Each request opened a fresh connection. Timing began before the client connected and ended at the first response byte or after reading the response. The full 0.2.1 path includes launching a protected client. The 0.2.0 client used its own TLS implementation directly. The VM run used the same workload with the staged 0.2.1 installation.

| Environment | Version | Median first byte | P95 first byte | Median total | Gateway RSS |
| --- | --- | ---: | ---: | ---: | ---: |
| Comparison guest | 0.2.0 | 2.831 ms | 3.572 ms | 2.901 ms | 14,128 KiB |
| Comparison guest | 0.2.1 | 56.108 ms | 60.321 ms | 56.155 ms | 11,576 KiB |
| VM with active swap | 0.2.1 | 74.727 ms | 84.571 ms | 74.837 ms | 12,012 KiB |

The paired run added 53.277 ms to median time to first byte. Gateway RSS excludes the broker and transient workers. These timings describe short local requests. They do not isolate swap overhead or predict provider latency. The comparison guest exited 0 with confirmed cleanup.

### Removal and security review at 33fe62e

The synthetic Messages session had no official Claude transcript. The normal uninstaller stopped at the history check. The test terminated its own gateway and destroyed the private PID namespace and tmpfs home, including the synthetic session and remaining vault. A separate clean-profile run completed the normal `npx openmodelbridge uninstall` path and verified that the application and launcher links were gone. All task-owned files, downloaded packages, temporary tools and exported archives were removed. The final check found no gateway or protected worker processes, no OpenModelBridge installation under the real account and no active sandbox jobs.

The original Claude and Codex commands returned versions 2.1.358 and 0.180.0 in a separate read-only executable check with an empty home. The launcher metadata and the metadata of `~/.claude/settings.json` and `~/.codex/config.toml` matched before and after the test. The live `~/.claude.json` and `~/.codex` directory metadata changed during the run. Neither path was mounted into the test environments. The test did not inspect or restore live session data.

The review traced terminal input, key derivation, storage, request authentication, mTLS bootstrapping, handoff and removal. The native helper locks memory before reading secrets. The broker supplies role-specific identities over private descriptors. The management path checks the executable and role in addition to the account and requires control mTLS. Project confinement remains essential. The new vault stores ciphertext in both backends. The old plaintext lookup remains gated by the swap check.

Two recovery details merit review before release. During first enrollment, [the store initializer](../../gateway/sealed.go) records the storage choice before writing the envelope. A failed first write can leave a selected store with no readable envelope. A subsequent unlock then fails closed. Also, [legacy migration](../../gateway/keyring_linux.go) checks the swap policy before and after the plaintext lookup. Those checks cannot establish that the policy stayed stable throughout the operation. Neither condition was induced on the shared VM.

The VM was not rebooted. This run establishes operation with active disk swap for the staged runtime. Fresh installation under the nested policy, full reboot, memory pressure, zram, encrypted disk swap and a live Codex integration under the host's managed policy remain outside this evidence.

## Recovery, latency and clean installation follow-up

The follow-up addresses the two recovery findings above. The implementation is in `9a26ec6`. Earlier migration results describe the original implementation. The legacy plaintext lookup has since been removed.

### Store recovery and legacy items

The first write records the selected backend and a pending flag before attempting to save the encrypted envelope. A retry can create an envelope only after confirming absence on that backend and checking that no sealed provider depends on it. If a helper reported failure after committing the envelope, the next attempt unlocks that envelope. The gateway reads the new envelope back before marking the first write complete. A damaged envelope, ambiguous keyring response or missing established store remains blocked.

The private broker no longer accepts a plaintext migration command. The only Secret Service lookup uses the reserved encrypted vault identifier. A legacy provider remains pending and unavailable even on hosts without swap. Its existing item is retained. The gateway rejects replacement of that provider while the plaintext reference is pending. An explicit disconnect or uninstall can still remove it.

- Job `8329f436-c6a9-434a-b7da-8165a3b2562b` reproduced the unreadable-store failure before the fix. Job `f924fa4d-c73e-483f-86b0-3088c8e9baed` passed the focused store tests with the race detector. They covered missing initial files, failed writes before and after commit, a keyring outage, malformed data and missing established credentials.
- Job `66730faa-9ca8-4478-94ee-f8808e21feb0` recovered the stopped 0.2.0 installation with a real synthetic Secret Service collection. The original item IDs survived `omb unlock` and the provider remained pending without a new prompt or file.
- Job `b4ed74ff-682b-4c7a-aa8f-61545d0e0cb6` passed Go race tests and vet after removal of the obsolete swap classification path.
- Job `09023864-7317-40c9-a3c2-025188d7d999` passed the update and rollback checks, including preservation of the unlocked vault, custom provider access and plugin activation.
- The Secret Service and Codex run `ef919aec-7a47-4c33-94c7-3d245b397f2e` passed the storage checks but timed out waiting for a provider confirmation after resuming. Job `b07b3e15-8391-48e7-a94e-4d93ce51cb1b` added picker diagnostics in the guest and passed all checks, including the resumed switch, the four providers and keyring removal. The timeout did not recur. No Codex behavior changed.

### Request latency

The native client writes the TLS 1.3 handshake and HTTP request in separate records. Small writes on the local TCP connection can wait for an acknowledgement. The client now sets [TCP_NODELAY](https://man7.org/linux/man-pages/man7/tcp.7.html) on its loopback connection to the gateway. The change retains per-request helpers, separate mTLS roles, verification and memory locking. It leaves provider connections and the Unix control socket alone.

The paired baseline used the same no-swap guest for 0.2.0 and the unoptimized 0.2.1. The optimized candidate ran in a separate guest with the same workload. Each row includes five warm-up requests, 40 measured nonstreaming requests and 15 streaming requests with eight text deltas spaced 10 ms apart. Timing starts before opening the connection. The streaming check requires all eight deltas and a final message stop. All times are in milliseconds.

| Version and run | Nonstream median first byte | Stream median first byte | Stream P95 first byte | Stream median total |
| --- | ---: | ---: | ---: | ---: |
| 0.2.0, paired baseline | 4.426 | 4.625 | 5.174 | 76.163 |
| 0.2.1, paired baseline | 67.043 | 64.714 | 71.724 | 136.458 |
| 0.2.1, optimized | 22.182 | 22.500 | 25.837 | 93.771 |
| 0.2.1, repeat with the repository fixture | 24.282 | 24.897 | 26.949 | 96.179 |

The baseline job was `d6f0c4f3-cfd5-408d-a54e-439f692b6f5f`. The optimized jobs were `fc56672a-4bf0-4f6c-8090-bac00050c2dd` and `3cd5cd76-de2f-447c-b9f9-0efcce07c494`. The first optimized run reduced the streaming median by 42.214 ms. The remaining difference from 0.2.0 includes starting the protected client and workers. These runs do not establish the cost of each component or the effect of swap on throughput.

### Installation and retirement

The VM test used the repository's [dedicated validation build](../../qa/prepare-pair.sh). Job `0aea1c2d-9432-410a-885c-c20133b977bf` compiled the Linux gateway and CLI for one fresh temporary home. The private archive SHA-256 was `b9559ad7e66e26aa56d4a6e1ca15bf845fbcaa36efa1fbfc9c3fb5ff8e9c8708`. This build has a narrower provider scope than the account package.

On the VM, a clean environment supplied only the temporary home, the pinned Claude Code 2.1.354 executable, local dependencies and the offline package. Running `npx --offline openmodelbridge setup claude` directly allowed the installer and launcher to use first-level Bubblewrap. The host retained the 8 MiB lock limit and active disk swap throughout. Setup started the protected gateway. The signed-out Claude session opened the provider menu. Normal uninstall removed the installation and links, preserved the synthetic original settings and left the original binary functional. The temporary home, its retained test profile and the downloaded tools were then removed. The test gateway PID was gone. No OpenModelBridge account paths or native workers remained.

The full conversation test ran in a separate loopback-only guest. Job `3b2a00cf-927b-431e-9eec-9697648bbc2c` stopped at the return to Claude because the resumed synthetic client lacked its subscription marker. The fixture now supplies the same fixed marker to that invocation. Job `5c390872-f5ea-4351-8645-1fe16386b32e` passed with a real synthetic external turn, explicit consent, a user-initiated native turn and ordinary uninstall. It verified the original transcript prefix, unchanged default profile and absence of an automatic turn.

The final review checked the store recovery paths, removal of plaintext migration, role separation, permission checks, request handling and cleanup. The VM test covered the signed-out launcher and clean setup using the dedicated build. The full account package and authenticated conversation were tested in disposable guests. The live account's launchers and primary configuration file metadata matched before and after. The original CLI executables reported Claude Code 2.1.358 and Codex 0.180.0 with a fresh home. The live Codex directory timestamp changed during testing. All guest jobs confirmed cleanup. The VM was neither restarted nor subjected to artificial memory pressure.
