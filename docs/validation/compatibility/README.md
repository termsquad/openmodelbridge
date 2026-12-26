# Linux account installation and update recovery

The experimental.3 preview still pins Claude Code 2.1.354. The package and update tests run as an unprivileged user in an empty account home with a loopback-only network. The interaction suites use a separate lab build with synthetic provider responses. The harness provisions the guest dependencies before the network isolation step.

## Reproduce

Run each command from the repository with TermSquad available. The product has no TermSquad dependency.

```sh
termsquad sandbox run --artifact export -- bash qa/run.sh package
termsquad sandbox run --artifact export -- bash qa/run.sh update
termsquad sandbox run --artifact export -- bash qa/run.sh main
termsquad sandbox run --artifact export -- bash qa/run.sh retirement
```

## Reproduced failures

- Job `bb06b53a-0450-4685-9a62-c62099ee1bf3` passed legacy setup but rejected the desktop fixture before reaching the provider menu. The previous installer also explicitly rejected any executable occupying the user launcher path.
- Job `dc127b48-aace-490f-a1a7-3d8b704a6cdb` passed the two ordinary mock upgrades. Changing the native version banner then prevented even an update lookup. The user saw a provider setup error.

## Boundaries

- The Linux package preserves the native install link. When required, the installer prepends its own bin directory through a marked entry in a user-owned Bash or Zsh startup file. It checks the block before removal. A shell alias, different shell, login profile that resets PATH or a terminal already open at setup can still select stock Claude. Check the command path in a fresh terminal. Neither launcher placement nor the separate profile isolates arbitrary programs running as the same user.
- The account build recognizes the usual session bus and runtime locations, strips the corresponding variables, denies tool access to the runtime directory and keeps the keyring disabled. A desktop login, actual Secret Service and custom D-Bus transports are outside these tests.
- The [Linux kernel documentation](https://docs.kernel.org/admin-guide/blockdev/zram.html) describes zram writeback. The [driver](https://github.com/torvalds/linux/blob/master/drivers/block/zram/zram_drv.c) reports `none` for a device without backing storage. The [Go tests](../../../gateway/memory_linux_test.go) simulate an empty swap table, RAM-only devices, disk, mixed, unreadable and malformed cases. The guest had no active swap. No live zram device or hibernation behavior was tested. Setup, key entry, gateway startup and the launcher check current policy. They cannot guarantee that host policy stays unchanged.
- The [update fixture](../../../qa/update.py) simulates 2.1.355 with a test executable and a corresponding compiled policy. Only 2.1.354 is a real CLI in this suite. The update server is local. No live OAuth, provider key, npm publication or GitHub release is involved. See [recovery limits](../../updates.md#recovering-after-a-claude-code-change) for the older gateway.

## Results

The [interactive regression run](main.json) in job `73409334-f27e-4b67-a1df-b52f0d1dfe3a` passed all 13 groups and the independent routing check. Both project settings fixtures loaded a benign environment marker. The confined Bash tool could neither read a synthetic runtime marker nor write the startup file. Client and control keys stayed unreadable. A write in the sandbox view did not persist in the application directory. After gateway restart, a missing external key caused HTTP 403 with zero upstream dispatches.

[Package test](../../../qa/package.py) job `3eebac73-5562-4aa8-91dd-4b7f5ef05c83` passed both installation layouts. It executed Bash with a fresh startup file, checked both command paths and invoked the official signed-out CLI through the launcher. Repeated setup left one PATH entry. Uninstall preserved the native symlink, stock settings, file mode and later shell edits. The test rejected a changed PATH block, a symlinked startup file and a nonstandard bus address. A fixture verified the desktop variables were absent in the launched process. The Zsh check covered startup file creation and removal only.

The private archive `openccmodels-0.1.0-experimental.3.tgz` was 2,725,648 bytes. Its verified SHA-256 was `280d09205f778370ae0edd062891f59eeb2beeba9bfb74cf333ca90b0fee8b03`.

Update job `36dee4c8-f9d9-4972-a5ac-87ed5506bb99` repeated the [existing failure and rollback matrix](../updates/README.md) with a loopback registry. A simulated CLI change kept launch blocked when there was no newer release. A stale pin and an inconsistent metadata-only pin change were both refused. The matching simulated candidate installed through `occ update`. The test verified state, profile, history, preferences and a provider refresh with the existing synthetic key. Changing the CLI banner back exercised the inverse transition through `npx openccmodels@latest update` before restoring the actual executable.

[Retirement job](retirement.json) `f73dc337-f626-4feb-8c38-ab88002b48cd` exercised the session migration launcher against a simulated external conversation. After consent the supervisor observed zero model requests before it entered the next synthetic user message. The native mock received prior context, the original history remained a byte prefix and removal finished. All four final guests reported confirmed cleanup.
