# Codex guest with the regular provider menu

The guest runs the installed management entry point and the pinned
Codex CLI 0.180.0 on Linux x64. It replaces the historical
[single-request check](private-check.md). The published account build
and the Claude-only validation build cannot activate this guest path.

## Owner experience

Use a private, unrecorded terminal in the disposable guest. Never send
credentials in a chat, a command line or a screenshot.

1. Run `omb`. Select a provider by name, code or number. Enter the key
   at the hidden prompt. Enter skips it. The menu closes after connecting.
2. Run `codex`. Use the native `/model` picker to choose an eligible model
   from the connected providers. Send a message when ready. Provider
   charges can apply, including tool continuations. There is no automatic
   test message, separate model menu or per-message spending confirmation.
3. Changing models at the same provider needs no history transfer form.
   Moving to another provider still requires explicit approval before it
   can receive prior messages, instructions, files and tool results.

The four external connections use the existing RAM-only gateway. A
gateway restart loses keys. Use `omb providers` to check availability
and manage connections. Disable and disconnect retain their usual warning.
The guest snapshots eligible models at launch. Reopen Codex to pick up
new rows. The gateway checks routing against current availability on
every inference request.

## Scope

The guest's inference picker is external-only. For a separate sign-in
check, the owner can run `codex login` or `codex login --device-auth`
in a remote terminal and verify with `codex login status`. Keep codes
and login URLs private. These commands run the pinned official executable
directly, in the guest's fresh home outside the workspace. Codex manages
its own account profile. The external server cannot mount it. Signing in
does not add ChatGPT models to the external catalog or route native
inference through OMB. The
[five-provider path](confinement.md) remains a separate simulation.
The guest provides one active terminal, a clean workspace and a fresh
Codex profile per launch. Profiles are retained inside the disposable
home on exit. Guest destruction removes them. Resume across launches,
arbitrary CLI flags, a live ChatGPT handoff and a production installation
are outside this experiment.

The wrapper checks terminal identity and passes a clean environment.
The first command uses the regular Go hidden-input helper. The second
starts the original terminal and verifies its process and UID before
passing one connected Unix socket to the observer. The external
app-server uses a separate network namespace. The observer only admits
the active external turn and thread. The two build bindings must match
the same temporary home. The guest gateway rejects Claude control and
inference operations.

## Validation

Run in separate disposable guests.

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 5 -- bash -ec 'bash qa/codex-login-dispatch.sh && bash qa/codex-check.sh confined-guest'
termsquad sandbox run --max-minutes 7 -- bash qa/run.sh package
```

The automated terminal driver uses only synthetic credentials and
loopback providers. For a separate owner-operated guest, stage the
project source without QA fixtures or any account data. Provide Node,
npm, Go 1.22+, Python 3, OpenSSL, flock and Bubblewrap. Use an empty
build home in a fresh guest without swap. The preflight checks local
startup and model discovery only. Never automate a real key entry or
send a real prompt from a batch job. Destroy the guest after the owner
finishes.

For a fresh disposable TermSquad minisandbox, provision the terminal
from the same build home before handing it to the owner.

```sh
bash scripts/prepare-codex-guest.sh
bash scripts/expose-codex-guest.sh
```

The terminal can skip shell startup files entirely. The second script
uses guest provisioning privileges to place two UID-restricted launchers
in `/usr/local/bin`. It refuses existing commands and checks both names
in a clean shell without startup files. Neither the product installer
nor the running commands require elevated privileges. In a separate
terminal check that `omb` opens the four-provider menu and press Enter
to skip. Only the owner should enter a key.

## Remote results

All automated runs below reported confirmed cleanup. The implementation
is `15386d9` on top of `ffd9957`.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `78d3352f-6d07-4a3b-b150-2f700625aee3` | 1 | Same-provider model change unexpectedly required a transfer form |
| `5cff0b8d-286c-421f-adfb-693a8c40fe72` | 0 | Signed-out startup and redirected input refusal for both commands |
| `1694555d-2ab6-4d00-8534-1af09144f972` | 1 | Two interactive turns worked. Go test build failed on an unused import |
| `84bf702a-21c8-443e-942b-06b1d778666b` | 0 | Hidden entry, no inference on connection or selection, two turns, confirmed provider transfer and third turn with prior context |
| `78d63f99-a2c9-42a0-8f28-be246d09b9ba` | 0 | Race-enabled Go tests, lab Codex tests and vet |
| `e9976b3a-6713-4c8a-ba07-7929bac9b0a0` | 0 | Claude package, installation, launcher, management, removal and restoration |

The final guest and package cases each passed 48 Node tests. The
interactive test used two CheaperInference models and one RouterPlus
model on local mocks. These automated runs did not use live inference.

## Owner-authorized guest, 2026-12-28

The guest used `166e2cf` and the real CheaperInference origin.
TermSquad confirmed deletion of all three guests below.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `198b3be8-f92c-4330-ba7e-e2ad57f65940` | 1 | No provisioner for the default terminal search path |
| `fa1a22fe-6f03-4d21-aa3a-5f8615f18d07` | 0 | New provisioning script on top of `166e2cf`. Verified collision refusal, UID guard and bare commands without shell startup files |
| `0ce36139-1133-4d49-ba32-2cf7f9526885` | 0 | Interactive session closed normally. Individual trial results follow |

The initial shell could not find `omb`. Guest-only launchers fixed both
commands. After the owner entered the key, `omb providers` reported 327
CheaperInference models. In a separate PTY, the native picker selected
`deepseek-v3.2`, which returned the expected arithmetic result. After
switching to `deepseek-v3.1`, the terminal displayed the expected prior
marker. This was a screen check. Two further arithmetic checks timed
out on the first turn, so independent confirmation of derived recall is
pending. An `aion-3.0-mini` attempt also exceeded the observation window.

On `deepseek-v3.1`, a shell read exposed a synthetic file marker. A
second trial returned the expected uppercase transformation of a fresh
random marker. Both files were removed. The `deepseek-v3.2` tool trial
showed an invalid provider stream. Its precise cause remains unknown.
These checks do not establish reliability, charges or support for every
catalog entry. The original CLI reported signed-out status. No ChatGPT
turn or cross-provider handoff took place in this guest.

## Stream error checks

The follow-up on `c328d5f` replaces a single generic failure with
fixed diagnostics. No provider error text, unknown identifier or tool
arguments are included in these messages. The change does not broaden
the accepted stream format. All three guests confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `7d1f960b-b0fc-445e-a58f-2f55bd51d88c` | 1 | Original decoder failed all six diagnostic checks |
| `d1b2665a-72a8-4d7b-b037-2e42c48ab5b6` | 1 | The test used a malformed string in the message field for a provider error |
| `468cfb48-bf97-4df4-a10d-b7fed0910f74` | 0 | Separate cases for malformed events and nested provider errors. Go tests, Codex lab tests, formatting and vet passed |

## Guest login dispatch

The `confined-guest` case on top of `9800205` checks signed-out status
before and after external mock turns with a native profile directory
present. It never requests sign-in. Both guests confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `86c7a1b6-956c-4d4f-a9ba-258107e50f6f` | 1 | Original wrapper rejected the official status command |
| `a444f865-bb36-49dd-8482-7dd52dbe257e` | 0 | Official status, argument restrictions, provider menu, three external turns and confirmed transfer. 48 Node tests, Go checks and vet passed |

The follow-up on `4c799fc` checks exact login arguments with a stub
before the isolated CLI test. Neither test starts device authorization.
Both guests confirmed cleanup.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `94bc702a-f822-41b7-9ea2-82fcccad9683` | 1 | Original wrapper silently rejected device login |
| `067bd456-af9c-4320-b0ad-6cf54baaefd7` | 0 | Login, device login, help and status forwarded. Extra arguments rejected with guidance. Confined guest, 48 Node tests and Go checks passed |
