# Codex on a VM without nested Bubblewrap

The TermSquad VM permits a first Bubblewrap sandbox. Starting another inside it failed while Codex read project instructions. This reproduced with an empty project and a standalone nested Bubblewrap invocation. The managed permission hook was enabled. Changing its configuration would not fix the namespace failure.

## Execution and trust

Setup and launch first inspect effective Codex configuration and managed hooks. Only the specific namespace denial during ephemeral thread creation selects the second path. The probe then verifies the installed executor on a synthetic workspace and repeats the isolated app-server check. It makes no inference request.

The app-server retains its existing mounts and namespace boundaries. An adapter inside that sandbox registers a local Codex execution environment over a one-connection loopback WebSocket with a fresh random bearer. The external server's listener stays in its private network namespace. A private pipe connects the adapter to the observer. The adapter has no gateway identity. The existing Responses relay continues to check the active thread and use the inference identity over mTLS.

The observer starts the official Codex `exec-server` over standard I/O with an empty home and an explicit environment. This process runs as the account user and is part of the trusted computing base. It runs outside the app-server sandbox so its tool sandboxes can start at the first level. No provider secret is supplied to it. The observer only forwards supported operations and constructs the tool policy from the project root and verified binary. Even background file metadata requests must carry the mandatory policy to the executor. Tool processes get restricted filesystem access and no network. Unknown requests fail locally.

## Validation

- Ubuntu 26.04.1 x64, 12 GiB active swap, Codex CLI 0.180.0, an independent official Claude Code 2.1.358 binary and no system socat. The unmodified release archive from job `49f4bb0e-1d68-4d5b-b9b3-c6b3316ea3a8` had SHA-256 `665b4a2dacc97ed9cb733f8eb9512a0310c8cc49bc2f04fefc9bcb5d50c2bc5a`.
- Ran offline npx setup from home with the local package. Selected both assistants, verified their launcher versions and checked bundled socat. A temporary shell startup file was created and removed in the test. The existing Bash startup file and original assistant settings retained their metadata.
- Entered two synthetic provider keys and a synthetic vault passphrase at hidden prompts. Neither key nor the passphrase appeared literally in the encrypted store or request bodies. Each local mock required its own authorization header and model.
- In the original Codex terminal, an external model requested a command that checked the encrypted store was unreadable and the client and control identity sockets were absent, then read a workspace marker. The mock verified the result. Switched to the second provider with explicit context consent and verified the original marker and tool result reached it.
- Uninstalled the package, removed the synthetic profiles and checked the pre-existing bridge marker, original launcher and configuration metadata, managed policy digest and executor cleanup. The earlier failed trials exposed a lingering executor and background metadata failures. Final validation passed after cleanup and request handling corrections.
- Disposable job `eb853c19-4e5e-4eef-a956-f2e2014e2b86` passed 56 Codex tests and the normal package integration, including mock native and external transfers, tools, resume and removal.

These observations cover the tested builds and synthetic providers. They do not establish live subscription behavior, billing, a real permission prompt or support for every future executor protocol. The installed Codex executable, its enforcement of the sandbox and the local account remain trusted.
