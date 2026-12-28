# Packaged Codex account trial

The working tree based on `fe6d172` ran in disposable Linux x64 guest `b0e24dc8-981e-4028-8bdb-b2665790fbd2` on 2026-12-28. The owner used `codex login` for ChatGPT and `omb` for CheaperInference. Both were independent of the test driver. The test used the original Codex CLI 0.180.0, a new workspace and synthetic data. Only the two authorized accounts participated.

## What happened

- The initial package matched the [previously tested archive](controls.md). The provider menu and local status form opened. CheaperInference had 327 eligible entries, including `deepseek-v3.1`.
- The first native turn finished, but its transfer checkpoint was invalid. The account advertised tools in an `additional_tools` developer item. The bridge now excludes these declarations from the live projection and rollout verification. The destination supplies its own tools.
- An inline selection and the interactive picker both hit a reconnect. The original CLI refreshes the selected provider's catalog during a switch. Asking the native app-server for the companion's catalog failed. OpenModelBridge now explicitly rebuilds the mixed view using the native provider's model list plus verified companion rows.
- The driver resumed the saved native turn, selected DeepSeek in the original picker, accepted the transfer and checked the selected route. DeepSeek returned the first synthetic value without that value in its prompt. The driver selected the original `gpt-6.3-astra` model, confirmed the return and asked for the second value. The terminal matcher timed out on the return. An in-memory comparison of the saved synthetic exchange confirmed all three answers, one copy of each original input and a single native thread ID.
- After `codex resume --last`, the fourth answer matched both values in their original order. Checkpoint counts progressed from two through four, six and eight items. The two providers retained isolated Codex threads. No transcript was edited.
- The first native file read failed because the packaged Code Mode host was missing from the isolated mount. The launcher now mounts only the trusted sibling helper read-only. Code Mode gave the inner command a different ID from its outer call. A completed command with no visible result was refused. A subsequent call with visible text blocks produced a verified checkpoint. The native assistant's replies did not contain the synthetic file value.

The account job was closed with exit 1 and confirmed deletion. Deploying the new gateway for historical Code Mode calls required a restart in this disposable guest. The previous gateway's in-memory key was lost. ChatGPT remained signed in but CheaperInference did not reconnect in time. **Delivery of the Code Mode output to a live external provider remains unverified.** The text round trip and resume were verified on the earlier catalog fix. They were not repeated with live accounts after the final Code Mode change.

## Reproduction and limits

Use a disposable supported account and the private Linux build. With explicit spending permission, connect ChatGPT through the official login, connect CheaperInference with `omb` and use an empty project. Open `codex`. Give the native model a synthetic value. Select the external model with `/model` and confirm sharing. Ask for the earlier value while supplying a different value. Switch back, confirm and ask for the second value. Close Codex, run `codex resume --last` and request both values without supplying them again. Compare in memory.

These checks do not establish billing, provider infrastructure, general model compatibility or permission for other uses. The trial used several successive private builds inside the same guest. Temporary diagnostics recorded event categories and verification flags only. The original CLI was unchanged. No account data was exported. The final package excluded the diagnostics.

| Job | Outcome |
| --- | --- |
| `7751fb6c-0d6e-499e-9d71-06db7bef755d` | Exit 0. Signed-out private package, exact login dispatch, all 65 Node tests, Go race detector, vet, profile toggles, installation and removal. Cleanup confirmed. |
| `3d59c77b-0cdc-440b-8ca1-7e7af75dc3c9` | Cancelled before the packaged loopback terminal run finished. No result claimed. |
| `2bb65d1c-e6a6-4b79-ad62-30836a587390` | Exit 0. Final packaged loopback run with five routes, menu, usage, command and patch history, both resume paths and confirmed provider disable. Cleanup confirmed. |

The archive from the independent private package check and the final build in the account guest both had SHA-256 `ac1518147ed0b74dbd12d058e3e8e984ef86c37dcaa97333a036bdfe5128adec`. The transferred archive matched the same digest. This digest predates the README update. The candidate was not published.
