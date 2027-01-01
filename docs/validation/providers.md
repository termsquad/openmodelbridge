# Provider compatibility

The tests use synthetic credentials and fixtures. The pinned clients are Claude Code 2.1.354 and Codex CLI 0.180.0 on Linux x64. A gateway test sends each client's request format through admission, authentication, model selection and streaming. It does not establish access to a paid account.

## Provider matrix

The new integrations were checked against the linked documentation on 2027-01-01. The protocol columns describe the upstream request. Claude Code uses Messages locally and Codex uses Responses locally.

| Provider | Claude Code | Codex | Catalog and access | Automated coverage |
| --- | --- | --- | --- | --- |
| CheaperInference | Messages | Messages | Authenticated tool-capable text catalog | Both pinned clients, mock accounts. Earlier live trials |
| Command Code | Messages | Messages | Public catalog, Provider API access required | Both pinned clients, mock accounts |
| RouterPlus | Messages | Messages | Anthropic catalog, fallback disabled for this integration | Both pinned clients, mock accounts |
| Fireworks Nexus | Messages | Messages | Coding catalog, aliases and Auto | Both pinned clients, mock accounts |
| [OpenDesign Cloud](https://open-design.ai/help/cloud-api/) | Messages for Claude, Chat for other text models | Same | Workspace key, `/v1/models` and user confirmation. Console IDs if discovery is unavailable | Gateway fixtures |
| [OpenCode Go](https://opencode.ai/docs/console/go) | Messages | Messages | Go key and authenticated [workspace catalog](https://opencode.ai/docs/console/api/models) | Gateway fixtures, stable and distinct session IDs |
| [OMP Pass](https://pass.omp.sh/) | Chat | Chat | Personal Stencil key. Only [DeepSeek V4.1 Flash](https://stencil.so/models) is enabled for external chat | Gateway fixtures, fragmented tool arguments |
| [Z.AI](https://docs.z.ai/devpack/latest-model) | Messages | [Responses](https://docs.z.ai/devpack/tool/codex) | GLM Coding Plan, international or [China](https://docs.bigmodel.cn/cn/coding-plan/tool/others) | Gateway fixtures |
| [Kimi Code](https://www.kimi.com/en/help/kimi-code/membership-guide) | Messages | [Responses](https://www.kimi.com/code/docs/en/third-party-tools/codex.html) | Membership key and selected IDs. International or China | Gateway fixtures, client identity |
| [MiniMax](https://platform.minimax.io/docs/m-plan/faq) | Messages | Messages | Subscription key and selected models. International or [China](https://platform.minimaxi.com/docs/guides/text-generation) | Gateway fixtures |
| [Xiaomi MiMo](https://mimo.mi.com/platform/docs/en-US/tokenplan/subscription) | Messages | Messages | Token Plan key for Singapore, China or Europe. Confirm access in the returned list | Gateway fixtures |
| [Alibaba Cloud](https://www.alibabacloud.com/help/en/model-studio/coding-plan) | Messages | Messages | Dedicated Coding Plan key, international or [China](https://help.aliyun.com/en/model-studio/coding-plan). Interactive coding only | Gateway fixtures |
| [StepFun](https://platform.stepfun.ai/docs/en/guides/developer/integrations/claude-code) | Messages for Step Plan, Chat for API | Same | Subscription or standard API, international or [China](https://platform.stepfun.com/cookbook/claude-key-setup) | Gateway fixtures for Step Plan and regional endpoints |
| [OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection) | Messages | Messages | Bearer key, user-filtered catalog and account routing preferences | Gateway fixtures, no routing override |
| [DeepSeek](https://api-docs.deepseek.com/api/list-models/) | Messages | Messages | Bearer key and model cards | Gateway fixtures, effort and output limits |
| [Charm Hyper](https://next-docs.charm.land/hyper/api/anthropic-messages.html) | Messages | Messages | Hyper key and public catalog with confirmation | Gateway fixtures |
| [Wafer Serverless](https://docs.wafer.ai/serverless/models) | Messages | Messages | Bearer key and per-model Messages flags | Gateway fixtures, effort and output limits |
| Custom Provider | Chat | Chat | Independent URL and optional key per instance. Discovery or manual IDs | Both pinned clients with loopback fixtures, plus Ollama, LM Studio, llama.cpp, vLLM, LiteLLM and Bifrost request profiles |

Chat means OpenAI-compatible Chat Completions. The Stencil route uses the [Oh My Pi provider reference](https://github.com/can1357/oh-my-pi/blob/main/docs/providers.md) for wire behavior and the pass terms for external access. Gemini, Claude and GPT models exclusive to OMP are excluded. The [OpenDesign text protocol guide](https://router.open-design.ai/docs/text-models/) describes the available formats.

## Limits

- The fixtures cover authentication, discovery or plan selection, request translation, streaming and error handling. The shared protocol tests exercise tools, tool results and malformed streams. The six custom server names identify fixture configurations. The tests use local HTTP servers with synthetic responses.
- Catalog metadata supplies model-specific limits when available. The picker offers documented reasoning levels where the client can represent them. A missing limit or effort setting leaves the provider or client default in effect. The gateway supports token counting for Wafer and the existing compatible routes.
- Chat conversion supports text and function calls. Signed thinking blocks, unsupported attachments and ambiguous tool history can prevent a transfer. The gateway returns an error before dispatch. The source transcript stays intact.
- Alibaba restricts Coding Plan to interactive coding tools. Users must follow the plan terms. OpenModelBridge does not inspect prompts to classify tasks. OpenRouter may apply its own internal fallback according to account settings. The bridge never retries through a different provider.
- The new integrations have no live inference results. The test with the official clients used a synthetic account and local HTTP services. Previous live observations are limited to [CheaperInference with Claude Code](readiness/README.md#manual-retest-on-5558b9b) and [Codex](codex/account-keyring.md).

### PR #4 review cases

- **MiMo Token Plan** tests cover discovery and Messages on `token-plan-sgp.xiaomimimo.com`, `token-plan-cn.xiaomimimo.com` and `token-plan-ams.xiaomimimo.com`. A region change retires the old route. The previous default PAYG connection requires explicit reconnection.
- **Catalog concurrency** tests pause discovery during automatic refresh, manual refresh, connection and reactivation. A second provider can serve a request while discovery is pending. A disconnect, model selection or key rotation invalidates the pending result. The cache tests cover shared refreshes, expiry, failure and empty catalogs.
- **Z.AI and Kimi Code** tests verify that Codex receives `response.incomplete` with `max_output_tokens` and usage, including when private reasoning consumes the budget. A truncated stream, an inconsistent terminal event or a partial tool group fails without releasing tools.
- **[StepFun API](https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create)** tests cover `reasoning` and `reasoning_content` in streamed and JSON replies. Claude receives thinking blocks and Codex receives the text and validated tool calls.

## Reproduction

Use a clean TermSquad Remote Sandbox per case. The package fixtures isolate networking before launching the clients. The `expanded` case uses two independent custom instances with local mock servers. Codex selected both in its native picker and streamed responses after a context transfer. Claude Code loaded both picker rows and streamed a response from the unauthenticated instance.

```sh
termsquad sandbox run -- bash qa/run.sh package
termsquad sandbox run -- bash qa/run.sh providers
termsquad sandbox run -- bash qa/run.sh codex-package
termsquad sandbox run -- bash qa/run.sh expanded
```

For the review cases, run the focused Go tests inside a disposable guest with Go installed.

```sh
cd gateway
go test -race -run 'Test(MiMo|Catalog|Cache|ResponsesTokenLimit|StepFunReasoning|NewProviderContracts)' ./...
```

The [CI workflow](../../.github/workflows/ci.yml) builds the project, runs Node tests, Go vet and race-enabled Go tests, and installs the private archive offline. `TestNewProviderContracts` exercises both request formats for all thirteen new providers. `TestCustomLocalChat` exercises local discovery, authentication, non-streaming Claude requests and streaming Codex requests.

## Sandbox results

The first provider, package and launcher runs used the working tree based on `9646b15`. The expanded and keyring runs included the subsequent routing and storage fixes. The custom handoff case used `7ba7460`. The confined Codex rerun included the guest-only menu fix in `d2b5fad`. The final CI commands ran on `d2b5fad`. Every job listed here exited with code 0 and confirmed cleanup.

| Case | TermSquad job | Checked behavior |
| --- | --- | --- |
| providers | `fcec8372-18e3-4248-a4ec-a82a51f80f6d` | Four providers, Nexus Auto, native return and idle throughput |
| codex-package | `28cc411b-eb11-4577-bb09-f10d7625b004` | Four providers, mixed history, tools and resume |
| package | `cb15c4af-75f0-4b73-b3d9-3fdfa2a24219` | Offline setup, launcher, removal and recovery |
| main | `9a9fee81-4f62-44f9-9d9f-31fb8b4588c4` | All groups and routing gate passed |
| launcher | `595bef7d-46ff-4464-a20d-149f45b65455` | Picker and resume passed. The direct-binary negative control reproduced the bypass outside the launcher |
| profiles | `10cd163b-7b6d-4c7e-88f0-fbbf99703218` | Profile separation and admission gate passed |
| retirement | `76e65971-ff36-43af-87c1-1fc81c090e9d` | Consent, native return and intact history |
| pair | `429dbf23-68ca-4e35-bfa5-a0198ed949c7` | CheaperInference picker and native return |
| expanded | `dc4a3880-b250-4283-a107-85fdc65119ef` | Two custom instances and both pinned clients |
| keyring | `44e0debd-224d-437e-b499-3950e23cc896` | Restart, independent custom secrets and individual removal |
| codex-check.sh confined-guest | `5b3b3a08-f26e-4348-a5c5-693317cdc2af` | Isolated Codex picker and provider controls |
| update | `782fba5f-26b9-4255-96ec-d7dfd70910f2` | Rollback and handoff including a custom RAM key |
| CI commands | `28604624-7de9-4f68-baa3-db2c3a6e2229` | Build, 71 Node tests, race detector, vet and offline installation |

During iteration, the five-slot fixture assertions and a pre-admission validation error failed before correction. The first keyring run stopped on an Ubuntu archive 404. The successful retry refreshed the guest package index before running the fixture. The isolated Codex test initially failed to display the expanded menu. The account build pages the list in groups of four. The confined guest uses the four routes enabled in that build. The rerun included a failure-only screen diagnostic in the disposable guest.

## PR #4 review validation

The focused regressions reproduced all four findings on `0c0627f` in job `a2a35402-c35b-4bfb-aef4-c9c09530b108` (exit 1). The corrected working tree was committed as `cac0e57`. The expanded case ran before the final SSE header and concurrent selection tests were added. The full CI commands covered those additions. All runs used synthetic keys and confirmed cleanup.

| Case | TermSquad job | Exit | Result |
| --- | --- | --- | --- |
| CI commands | `799c627e-f5e2-45f3-a5da-8ccb79f31b6f` | 0 | TypeScript and Go build, 71 Node tests, Go vet, race-enabled Go suite, Codex lab tests and offline archive checks |
| expanded | `1ac5c87e-c004-4e66-8b51-f09a1dafb88c` | 0 | MiMo selector and hidden prompt, two concurrent custom connections and both pinned clients |
| package | `6d84fc5c-42b8-4cb2-b9bb-eb28601e3b1a` | 0 | Offline installation, launch guards, recovery, removal and restoration |
| providers | `dd88f05a-b068-4c6b-8ba8-e50d5f5769d0` | 0 | Original four providers, Nexus Auto, native return and idle throughput |
| update | `6daddcd0-6a5b-4f4d-8b2c-cbc031e7329e` | 0 | Concurrent catalog and status changes, rollback and handoff with independent custom key and selection |
