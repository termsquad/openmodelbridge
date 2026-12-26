# Plugin and hook update validation

Historical report for [commit e7372e4](https://github.com/termsquad/openmodelbridge/tree/e7372e46994bf3f0d251ac06a9ce3441d9eb5b95). Use that checkout to reproduce these runs. See the [current update guide](../../updates.md) for the supported installation format.

Linux x64 with Node 22.24.0, Go 1.22.2 and Claude Code 2.1.354. The package checks use empty account homes and the interactive suites use a separate synthetic profile. Provider traffic and the npm update registry are confined to loopback. Guest preparation downloads the toolchain and dependencies. No login, live inference, release or publication is required.

## Reproduction

From a clean source checkout with TermSquad available, run each command separately.

```sh
termsquad sandbox run --artifact export -- bash qa/run.sh package
termsquad sandbox run --artifact export -- bash qa/run.sh update
termsquad sandbox run --artifact export -- bash qa/run.sh main
```

For the bridge run, use a disposable checkout. Export only the specified files into a new directory before sending the source snapshot. The remote job builds both archives, installs the previous one and offers the new code through a simulated stable release. The registry fixture rewrites versions because the updater accepts only stable upgrades. It omits SDK dependency resolution for the simulated npx command. The package job installs the full non-optional dependency tree separately.

```sh
mkdir previous
git archive 40b0bd100545587e160a555e02a6a564dcc0ff84 cli plugin gateway scripts package.json tsconfig.json LICENSE README.md | tar -xf - -C previous
termsquad sandbox run --artifact export -- bash qa/run.sh bridge
```

## Observations

- Negative control `5ede3bb8-4424-4709-bedf-700551cd66aa` ran the old updater. When a changed plugin arrived with the old fingerprint, the updater reported success because it ignored the plugin files. An actual change to the fingerprint failed the old manifest equality check.
- Native CLI probe `21b2e833-c90d-41e4-9a61-bbcc809c2670` ran the two command handlers using `claude plugin test`. A syntactically valid but empty registration function failed the same test.
- Regression job `9dd0762b-afee-4839-b35a-4b24623ff17b` passed 13 groups and the independent routing gate with the session plugin. These include the native picker, both slash commands, streaming, tools, conflicting settings and restart with a missing key. The subsequent launcher guard checks the presence of all required files.
- Initial bridge job `1c1fd552-b336-4d38-8c6d-c8c0631a39de` upgraded from the prior gateway without changing the plugin fingerprint. It then accepted a changed plugin and showed the updated provider menu in the original CLI. Starting directly with a changed fingerprint on an older gateway remains unsupported.
- Native validation in job `cbb524e3-adc2-436a-900c-e0b51a149db6` rejected a second entry in `hooks.json`. The expanded successful fixture uses a static import from the single entry module. The separate two-entry fixture must be rejected.
- Consumer install `74b0306f-95b5-4212-9115-67ea0312461c` encountered a registry 404 for the newly selected eventsource-parser 3.1.2 tarball. The CLI archive now ships the runtime dependency lock, including the tested 3.1.1. For the historical package only, the bridge fixture preinstalls that dependency into its disposable consumer because the original package did not ship a lock.

## Acceptance checks

The [update fixture](../../../qa/update.py) changes the plugin version and the provider menu. The new label exists only in an imported helper. It checks the following conditions.

1. Reject a mismatched fingerprint, absent entry file, invalid path, incorrect plugin identity, syntax error, empty registration and duplicate entry points. Keep the original PID and plugin bytes.
2. Fail the final runtime version check after exchange. Restore the complete previous tree and open the old provider menu through a fresh interactive Claude process.
3. Accept the healthy package through `occ update`. Compare the settings, synthetic history and authentication marker, session registry and installation metadata byte for byte. Verify the bundled plugin version and additional file. Open the updated menu through the original Claude binary. Refresh the simulated provider using the retained RAM key.

The tests exercise the supported plugin file layout and the two existing command contracts. They cannot establish compatibility with arbitrary future UI behavior or authenticate a publisher independently of npm. Managed plugin restrictions, credentialed accounts and public distribution remain outside these runs.

## Final archive and update runs

| Job | Result |
| --- | --- |
| `089500f1-c5dc-4cd2-a460-499986933d60` | Signed-out installation, repeated setup, missing hooks file refusal on resume, both launcher layouts, standalone npx installation and removal passed. |
| `f070cd8e-fe95-4f56-8e9f-d36f0c474b96` | Fresh installation passed the seven plugin rejection cases, byte-for-byte rollback, old and new menu checks, provider refresh and prior update suite. |
| `62abeeed-ac63-423a-bc2a-485aa7d20fe8` | Previous gateway and installed marketplace plugin passed the same sequence after the bridge. The session plugin provided the updated menu. |

The private archive `openccmodels-0.1.0-experimental.4.tgz` was 2,740,383 bytes. SHA-256 verification returned `e730475855f24d5003b90dd8477c320dc8e1fdec0308729e536ea0f47c3fc815`. The shipped lock selected eventsource-parser 3.1.1 and contained no development-only entries. Both update test archives were confined to the remote guests.
