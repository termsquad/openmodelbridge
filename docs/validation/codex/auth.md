# Codex authentication checks

The interactive [fork experiment](forks.md) used a custom mock for the
native route. The next check uses Codex CLI 0.180.0's built-in OpenAI
provider and a **synthetic ChatGPT profile**. A separate, owner-operated
login check has no connection to the mock gateway.

## Owner sign-in from the standard CLI

The owner used the official Codex CLI in a disposable Linux x64 guest.
The default profile had no active login before the check. The owner ran
`codex login` in the guest terminal. A separate `codex login status` in
the same account, without a `CODEX_HOME` override, confirmed ChatGPT as the
login method. The check required no OpenAI API key, OMB gateway, launcher
or external provider. Only the result of the status check was reported.

Keep the login terminal private. Never export the profile or use it in
the mock tests below. Destroy the guest after the authorized checks.

## One native turn and model discovery

After separate authorization, the original CLI completed one ephemeral
turn using its built-in OpenAI provider. The guest used an empty working
directory, a clean environment and the read-only sandbox. A private mount
hid the guest image's user instructions for this process. User configuration,
project instructions, shell tools, search, plugins and hooks were disabled
for the check. The verifier compared the reply in memory. It observed one
completed turn, one matching answer, no tool items and no workspace files.
The CLI still reported a ChatGPT login afterward.

The official app-server then answered `model/list` without starting a
turn. This account returned nine distinct visible model IDs, one default
and no additional page. The fixed lab ID `gpt-5.4` was absent. The
observation is specific to this account and run. It does not establish
access to every listed model. OMB never received the real account profile
or handled that turn. No external provider took part.

## Optional private device sign-in

Only the owner can perform this step. Use a fresh, disposable Linux x64
guest, a regular user, Node.js 22.15+ and npm in the standard system path,
a private unrecorded terminal, a tmpfs at `/dev/shm` and no swap. Do not use
an existing machine profile, an agent tool, a shared pane, a recorded shell
or a command that returns terminal output to an agent. The checks for a TTY
and a clean guest cannot guarantee privacy.

Copy only [prepare-codex-login.sh](../../../qa/prepare-codex-login.sh)
into an empty directory in that guest. Review the script and run it there.

```sh
bash prepare-codex-login.sh
```

The script installs the pinned CLI in a temporary directory, verifies its
version and signed-out status, and invokes the official
[device code flow](https://developers.openai.com/codex/auth/).
Use the OpenAI page privately. Stop if device sign-in is unavailable or
the destination is unexpected. Never share codes, login URLs, screenshots,
tokens, profile files or terminal output. Report only whether the final
`PASS ChatGPT login` appeared. The script checks the login method with
`codex login status`, requests no inference and removes its temporary
profile on exit. Destroy the guest afterward, including after any error.

This checks the original CLI login only. It does not test a real transfer
or establish support for using an account with third-party inference.
Do not place real credentials in any of the integration fixtures.

## Disposable automated checks

```sh
termsquad sandbox quota
termsquad sandbox list
termsquad sandbox run --max-minutes 3 -- bash qa/codex-login-check.sh
termsquad sandbox run --max-minutes 3 -- bash qa/codex-check.sh fork-auth
```

The first job exercises the batch and cancellation guards and the signed-out
`--check` option. It never requests a device code. The second runs under
network isolation with only the loopback interface available. The fresh
test data follows the upstream [account fixture](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/tests/common/auth_fixtures.rs#L142-L207).
The local workspace service supplies the [required HTTPS origin](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs#L639-L695)
with a separate test certificate. No OpenAI API key is used.

## What the simulation demonstrates

The official CLI sends the synthetic bearer and account ID directly to the
native Responses mock on the first and last turns. The OMB relay rejects
authorization, account and API key headers from Codex. Both the relay
and external mocks reject the synthetic account markers in headers, paths
and bodies. Each external mock still checks its own provider key. The test
compares the disposable profile with its initial contents at the end.
It also checks file readability under `codex sandbox` before each client
launch. These checks cover the tested paths and do not establish that
arbitrary tools or plugins are safe.

The current `fork-auth` driver first queries `model/list` with two synthetic
native models. The supervisor supplies that snapshot separately from the
mixed catalog. The picker requires distinct, unambiguous IDs, a complete
page and one visible default. A mixed row cannot grant native access on its
own. The single fixed-model gateway control remains a separate experiment.

The driver selects six rows across five providers in `/model`. Seven
turns exercise native A, four external routes, native B and finally
native A again. Each automatic resume must display the previous answer
before the next marker is entered. The CLI manages three related thread
IDs. The final change stays on the same OpenAI child with no transfer
form. Both native destinations are loopback mocks.

The test uses HTTP streaming, explicitly turns off request compression and
declines WebSocket upgrades on the native mock. The mock provides workspace
discovery but no rate-limit data. The CLI reports errors for these auxiliary
reads. No OAuth exchange, real account, real inference, token renewal,
production transport or subscription entitlement is established here.
[OpenAI's gateway instructions](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway#sign-in-with-chatgpt-through-a-gateway)
limit ChatGPT sign-in to first-party inference. The user-owned authentication
check above cannot validate the combined product.

## Remote evidence, 2026-12-27

The owner sign-in check used stock Codex CLI 0.180.0 independently of
the checkout at `3a5d816`. Guest `f8f37d8f-30d5-4124-85b6-3be0d81f5103`
reported a signed-out default profile first. After the owner signed in,
the CLI status command exited 0 and matched the ChatGPT login method.
The status check itself made no model requests. The separately authorized
native turn and catalog checks used the same guest at checkout `749f46e`.
All three checks ran independently of the integration harness. The guest
finished with exit 0 and confirmed deletion. No profile was exported.

### Native catalog regression

The following disposable guests used the working tree based on `749f46e`.
The last three exercised the code committed as `bd7ee68`. Each confirmed
cleanup. The full cases ran 43 Node tests, the default Go suite, the
Codex lab tests and Go vet. No owner credentials or catalog files were
transferred into these guests.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `6666e415-0a25-46b9-987c-b3e36dcde782` | 1 | Original picker passed 15 tests and failed all four new native catalog cases |
| `af65ef1c-afe8-4799-a53f-432872f3c6f9` | 0 | All 19 picker tests passed, including a nine-model catalog and rejection of ambiguous rows |
| `3d38e7eb-69c9-4f56-834b-eb277d7790e5` | 0 | Six-turn rehearsal returned to the second native model |
| `641287ec-b291-43f4-bb82-f40190f574c9` | 0 | `fork-auth` completed seven turns with both native models, two visible resumes and unchanged synthetic credentials |
| `4830d95e-4ada-48eb-9a21-44e170a25faa` | 0 | `fork-tui` retained the single native model and six-turn signed-out control |
| `8985f7ec-2775-40be-9e33-2f3dcf15e1e8` | 0 | `tools` kept the external profile independent, including cancellation, workspace editing and rejection of the old route |

### Earlier login and synthetic account checks

The login rehearsal started from `d4502b2` and is committed as `4f5eb3c`.
The PTY cancellation case reaches the local confirmation prompt, types
`cancel` and verifies that the script stops before installation. No
automated job is allowed to type the private handoff confirmation.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `9e428849-b642-4e0c-b275-a4a7dc088b2d` | 1 | Missing standalone script |
| `a59fff4d-27f2-4b31-9482-11cd90dce985` | 0 | Batch rejection and pinned CLI signed-out check |
| `4944e1af-c904-4110-a1df-2c3c986f9e88` | 1 | Command substitution tested the wrong output descriptor |
| `385fcf4d-db06-4015-83fc-f2e17bbfaa68` | 0 | Checked the shell's terminal descriptors, cancellation and signed-out status |

The integration experiment used a working tree based on `d4502b2`.

| Guest | Exit | Observation |
| --- | ---: | --- |
| `2d621f02-e590-4b0f-a20e-f301c7ac24b7` | 1 | Account discovery failed in the initial synthetic fixture |
| `ef93d4e0-7b6d-40b4-aa0c-54fda83caa9e` | 1 | Missing HTTPS workspace origin |
| `3d103880-e591-43a8-9e13-bf796cd4dae9` | 1 | Workspace TLS mock received no successful discovery |
| `49753102-f4bc-4f71-82a2-e4fe7427d6fc` | 1 | Discovery reached the separate TLS server but failed before inference |
| `cccac06e-ed56-45a6-9eb6-fbdfc778e16d` | 1 | Explicit response length restored discovery. Client shutdown interrupted a background account reply |
| `c3c2553d-c34e-49ec-9c9f-ea53a5efc9dc` | 1 | First child resumed without the previous answer visible inline |
| `ffcb7d16-40a4-4e8e-8fd8-d857d34ee7fc` | 1 | Confirmed history on `thread/turns/list` while the terminal check still failed |
| `6dd555bb-7cec-4df2-a7cf-93aebd6461e4` | 1 | The separate transcript view showed the first answer but did not confirm the last external reply |
| `80bea8b7-e10f-4533-8d9e-b1f3921478cb` | 1 | All six turns arrived in order. A resize signal did not restore the expected inline display |
| `878fdfb4-1992-47e9-9ea8-8c35d8344bcc` | 1 | A width change also disrupted the next turn in the PTY |
| `b3905570-7c55-4a6c-98d5-d4dcab673ebb` | 1 | Raw output and expanded turn details preserved six turns without fixing the inline display |
| `0adcbd5f-3d73-4267-b5ce-4c5fca3e2418` | 0 | Terminal probe handling, six turns, two visible resumes and unchanged synthetic account |
| `e2fa6c60-1068-43c7-a991-343f2dcfca07` | 0 | Built-in OpenAI provider, both replays, three denied credential file probes and four isolated external routes |
| `2e0714b4-5d16-43ff-8ff8-81618f147558` | 0 | Signed-out fork regression, six turns |
| `b743d6a9-0958-495b-99aa-351aaa201036` | 0 | External-only workspace edit, streaming, refusal and recovery |

The last three jobs tested `191aa6c`, including 39 Node tests, the default
Go suite, Codex lab tests and vet. All listed jobs confirmed cleanup. No
credentialed profile was exported.
