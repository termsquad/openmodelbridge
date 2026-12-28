# Codex launcher and independent profiles

On 2026-12-28 the Linux x64 working tree based on `02e11fd` added
opt-in account setup for Codex CLI 0.180.0. These disposable guests
used synthetic accounts and loopback inference. The [live picker
trial](paired.md) used a temporary driver before packaging. The
packaged driver has not been tested with real accounts.

## Reproduction

Run each command from the repository root in its own disposable guest.

```sh
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh package
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh codex-package
termsquad sandbox run --max-minutes 5 -- bash qa/codex-check.sh confined-guest
termsquad sandbox run --max-minutes 5 -- bash qa/run.sh update
```

The package case uses the ordinary private archive and the original
npm-installed Codex CLI. It calls setup twice, both alone and alongside
Claude. A synthetic signed-in profile and a signed-out original profile
make the difference observable through `codex login status`. Repeated
switches must leave Claude's mode and the synthetic credential unchanged.
Invalid mode data blocks launch. Removal retains both Codex profiles.

The codex-package case substitutes loopback provider URLs and a synthetic
CA in the guest before packing. Never distribute this fixture. It runs the
installed launcher, official TUI and two provider-bound app-servers.
Only Codex's native server sees the ChatGPT profile. External requests use
the existing gateway. The test checks prior user messages and actual
assistant replies in both directions. Each transfer requires a separate
confirmation. Tool and attachment history, failed or incomplete turns,
and oversized transfers cannot cross the native boundary.

## Runs

| TermSquad job | Exit | Observation |
| --- | --- | --- |
| `4c2db93d-a233-450f-8028-a03af4124a16` | 1 | Original guest rejected the Codex toggle |
| `de3860cd-3c5a-42da-b485-4a633e9a679e`, `8d6e22e4-5708-4666-8cee-bdee9c16cfaa` | 1 | Guest PATH omitted Node |
| `8f5b7455-dcab-4610-a347-070309cb08c6` | 0 | Disabling during a conversation preserved its external routes |
| `6ac7e0b1-6226-423b-9cbf-3beb9c789a2a` | 1 | The initial version probe created a default profile. The probe now uses an empty temporary home |
| `a6cbd87f-0769-4f1b-83f7-d356105e414b` | 0 | Standalone and shared launcher installation, repeated setup and removal |
| `ddbd72d2-5e5d-40a1-a24f-08b322478de3`, `b92ff934-2e68-4703-acba-83f81d9bb615` | 0 | Confined guest completed native → external → native through the picker |
| `db416510-33f5-4146-9175-16c6fea61cd7`, `6055d47d-a7fa-4933-944c-cc72534d83cb`, `0dd0e532-48c7-46ab-954b-df33f629e5b7` | 1 | The package guest installed the CLI under a denied temporary path. Setup now rejects that location |
| `26e13c81-7c60-4b24-9b47-21457ab0e0b8`, `a6c0f202-091d-4564-8440-8c058ba202cd` | 1 | Diagnostic fixtures lacked the offline archive path or the complete npm CLI distribution |
| `39be2d65-a95b-4fdf-958f-ee4c0d985174` | 0 | Synthetic login changed with the selected profile, with Claude disabled independently |
| `20f972a8-e516-493b-8f7b-44d0e886e3da` | 0 | Loopback package round trip with the complete CLI distribution installed under the guest account |
| `93b3e03f-fe39-4811-b384-1e0c331ec2be` | 0 | `codex-package` blocked uninstall during a native turn sequence. After `off`, the next login check was signed out, the original terminal completed both switches, and `on` restored the signed-in profile |
| `c94406bd-b4ed-48f9-b6ed-2ba65efa47c1` | 0 | Update, rollback, candidate imports, in-memory key handoff and Claude plugin validation |
| `e91e5879-b12c-47bf-ac1e-1c25a6f4656d` | 0 | Login argument dispatch, 53 Node tests, race-enabled Go tests, vet and the private package case |
| `eed197cb-e7b4-4b18-a2f5-6dd7e971c3d0` | 0 | Private Linux archive, clean package install, profile toggles, removal and checksum verification after transfer |

The private archive retained the development version `0.1.0-experimental.9`.
Its SHA-256 was `fdfc367edc696eb095f87a6f49c7b2447d5ebeab2e68cdc05144d1f01f7930d7`.
Use the digest to distinguish it from earlier builds with the same version.

TermSquad confirmed deletion of all the guests listed above. These checks
do not establish general model support, billing, provider approval or
support for changing the provider of an existing saved Codex thread.
