# Live Codex tool handoff and Linux keyring recovery

On 2026-12-28 the private Linux x64 build from `733f852` completed an eight-turn conversation with ChatGPT (`gpt-6.3-astra`) and CheaperInference (`deepseek-v3.1`). The original Codex CLI was version 0.180.0. The trial verified the [previously outstanding Code Mode transfer](account.md) and tested [keyring recovery](keyring.md) with an authenticated provider request.

The archive matched the private package check, SHA-256 `827ec51e40fbd02b044b2f8d66bfc4e999a593fef1491bd5e3aee2e5b6ff8a25`. An initial build differed in file permissions. The guest reproduced the package fixture's source modes and checked the complete archive again before installation. The owner signed in through `codex login` and connected CheaperInference through `omb` in a private terminal. No OpenAI API key was supplied. The remaining external slots were unavailable.

## Observations

| Stage | Result |
| --- | --- |
| Native tool | ChatGPT received a synthetic ticket A and read a file once through Code Mode. The random file value appeared in the tool output and was absent from the prompt and assistant text. |
| External recall | After a confirmed model change, DeepSeek received ticket B and returned the exact file value without calling a tool. It omitted A from this two-part response. |
| Resume from an external turn | After consent at `codex resume --last`, ChatGPT recalled B without being given the value again. |
| Same-terminal round trip | Following a confirmed switch, DeepSeek received ticket D and returned A when asked separately. After switching back in the same terminal, ChatGPT returned D. |
| Gateway restart | With the terminal closed, the driver stopped the gateway and ran `omb providers`. The process ID changed. The Linux keyring connection remained available and a fresh authenticated CheaperInference catalog request succeeded without key entry. |
| Resume after restart | ChatGPT recalled A, B and the first file value in order. The original thread ID was unchanged. |
| Reverse tool handoff | After restart, DeepSeek ran a single command to read a second file. Its answer omitted the file value. ChatGPT returned the exact value without running another command. |

The first driver stopped on a mismatch between its terminal model matcher and the saved checkpoint. A second stopped when the external answer omitted A. The driver resumed the original conversation after each stop. The separate recall checks above passed. The audit found one native rollout, each of the eight prompts once, two matched tool calls and outputs, and a final checkpoint of 21 items. Both file values occurred once in tool results and never in user messages. The workspace contained only the two test files.

## Reproduction and limits

Use an isolated account, a password-protected GNOME login keyring, the verified private package and explicit consent for both providers. Follow the [Codex setup](../../../README.md#codex-setup) and confirm `Linux keyring` in `omb providers`. Use a fresh project and random values. At each change, verify the destination in the Codex model menu and approve context sharing only for the test conversation. Keep file values out of the source assistant's reply and the destination prompt. Verify subsequent answers against the fixture in memory. Restart only the disposable gateway between completed sessions.

The bridge retains a native thread and uses isolated external threads. This does not demonstrate changing the provider identity of a saved Codex thread. The trial did not cover an OS reboot, interruption during an active turn, other external providers, billing or contractual approval. No real credentials, transcripts or tool payloads were exported.

TermSquad job `90aba58e-b19a-43ca-82a5-0de526ef384f` finished with exit 0 and confirmed deletion. No package was published.
