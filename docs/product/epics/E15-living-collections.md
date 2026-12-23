# E15 — Living Collections

Current epic for [§3.11](../prd.md#311-living-collections). The owner decides which correspondence can enrich a named project or person.

- [x] Install a scoped source, inspect a real preview, approve recurring updates and retain manual edits on replay.
- [x] Discover recent senders on request, select several and retain separate identities for namesakes.
- [x] Link people to ongoing work and show evidence for communication observations.
- [x] Exercise Microsoft device flow, bridge connection, a local feed and optional CLI analysis with synthetic responses.
- [x] Keep one schedule owner, recover from missed runs and expose pause, repair and removal.
- [x] Exercise the desktop flow with synthetic data and no live account.

Evidence lives in the [core tests](../../../packages/core/src/collections/collections.test.ts), [sources](../../../packages/core/src/collections/sources.test.ts), [runners](../../../packages/core/src/collections/runtime.test.ts) and [desktop journey](../../../apps/desktop/e2e/collections.spec.ts). Live account pairing, provider output and third-party host task creation remain unverified. See [setup and recovery](../../guides/agent-integration.md#living-collections).

### Conversation and scoped replies

- [x] Recognise an existing setup without enumerating senders or starting a connector. See [discovery](../../../packages/core/src/collections/detection.test.ts) and [socket verification](../../../packages/core/src/collections/bridge-transport.test.ts).
- [x] Ask a follow-up question, accept edits and use an explicitly selected People excerpt. Show approved variations and exclusions. See [assistant](../../../packages/core/src/collections/assistant.test.ts) and [desktop integration](../../../apps/desktop/src/main/collections.test.ts).
- [x] Require one-person consent, run automatically for eligible fresh text, stop on drift and recover without replay. See [reply schedules](../../../packages/core/src/collections/replies.test.ts). Verification uses simulated accounts, providers and transport. Live sending is unverified.
