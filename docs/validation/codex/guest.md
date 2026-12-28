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

This guest is external-only. No OpenAI credential, ChatGPT account,
Claude installation or default user profile participates. The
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
termsquad sandbox run --max-minutes 4 -- bash qa/codex-check.sh confined-guest
termsquad sandbox run --max-minutes 7 -- bash qa/run.sh package
```

The automated terminal driver uses only synthetic credentials and
loopback providers. For a separate owner-operated guest, stage the
project source without QA fixtures or any account data. Provide Node,
npm, Go 1.22+, Python 3, OpenSSL, flock and Bubblewrap. Use an empty
build home in a fresh guest without swap. Run
`bash scripts/prepare-codex-guest.sh` and expose the generated commands
from the build home's `.local/bin` in the guest terminal. The preflight
checks local startup and model discovery only. Never automate a real
key entry or send a real prompt from a batch job. Destroy the guest
after the owner finishes.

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
model on local mocks. No live inference or billing was verified.
