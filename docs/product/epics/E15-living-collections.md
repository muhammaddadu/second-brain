# E15 — Living Collections

Current epic for [§3.11](../prd.md#311-living-collections). The owner decides which correspondence can enrich a named project or person.

- [x] Install a scoped source, inspect a real preview, approve recurring updates and retain manual edits on replay.
- [x] Discover recent senders on request, select several and retain separate identities for namesakes.
- [x] Link people to ongoing work and show evidence for communication observations.
- [x] Exercise Microsoft device flow, bridge connection, a local feed and optional CLI analysis with synthetic responses.
- [x] Keep one schedule owner, recover from missed runs and expose pause, repair and removal.
- [x] Exercise the desktop flow with synthetic data and no live account.

Evidence lives in the [core tests](../../../packages/core/src/collections/collections.test.ts), [sources](../../../packages/core/src/collections/sources.test.ts), [runners](../../../packages/core/src/collections/runtime.test.ts) and [desktop journey](../../../apps/desktop/e2e/collections.spec.ts). Live account pairing, provider output and third-party host task creation remain unverified. See [setup and recovery](../../guides/agent-integration.md#living-collections).

### Conversation and scoped replies in 0.7.0

The owner chooses who is covered separately for note updates and automatic replies. A request in chat can propose a policy. Only the desktop review can activate it.

- [x] Recognise an existing setup without enumerating senders or starting a connector. Verify the process on the connection that will receive the credential. See [discovery](../../../packages/core/src/collections/detection.test.ts) and [socket verification](../../../packages/core/src/collections/bridge-transport.test.ts).
- [x] List direct phone chats on request, including older and outgoing-only chats. Exclude groups, self and unresolved identities. Check sender and owner identity before reading text. See [source fixtures](../../../packages/core/src/collections/sources.test.ts).
- [x] Support selected people, a fixed list of current chats, everyone including new chats, or new chats only. Honour exclusions on later runs and keep delayed history from enrolling an old chat as new. See [audience tests](../../../packages/core/src/collections/audience.test.ts).
- [x] Ask follow-up questions, accept edits and show examples of tone. Compose a fresh reply using bounded context and check it in a separate call. See [assistant tests](../../../packages/core/src/collections/assistant.test.ts) and [desktop integration](../../../apps/desktop/src/main/collections.test.ts).
- [x] Pause older fixed-wording schedules for fresh approval. Recheck context before each disclosure and delivery, prevent overlapping policies, and recover from uncertain sends without replay. See [reply schedules](../../../packages/core/src/collections/replies.test.ts).

Verification uses synthetic conversations and simulated providers and delivery. It does not establish real-world reply quality or confirm live delivery. The bridge can miss events. A new message can arrive between the last check and a send.
