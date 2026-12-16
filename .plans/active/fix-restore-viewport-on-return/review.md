## Findings

### [P1] Recover the streaming reply from data Pi actually sends

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/app-main.ts:1168-1177`

Pi’s RPC mode calls `toJsonEvent`, which strips `partial` and sends `message_update` without `message` (`dist/modes/rpc/rpc-mode.js:240-241` and `dist/modes/json-event.js:13-27` in the installed Pi package). Tau forwards that event unchanged, so this branch never runs and a reconnect still loses the reply’s beginning until `message_end`. The new test hides this by casting an invented payload to `JsonAgentSessionEvent`. Accumulate text and thinking on the server, include the in-progress reply in the snapshot, and test reconnects with real RPC-shaped deltas.

### [P1] Restore the history epoch when returning to a kept tab

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/app-main.ts:2451-2453`

Switch from A to B and back to A, then scroll elsewhere or return to the bottom. `restoreParkedView()` calls `clearConversation()`, which clears `shownHistoryEpoch`, but only a snapshot sets it again. Every save for the restored tab now returns early, so a reload or reconnect takes the reader back to the position saved before switching tabs. Store the epoch with the kept view and restore it alongside the messages.

### [P2] Save a position for conversations started in an empty tab

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/reading-position.ts:41-43`

Start a new conversation, exchange several messages, scroll up, and reload. Only messages rendered from a snapshot have `data-entry`, so there is no earlier marked element in this tab. `readPosition()` returns null and Tau treats the reader as if they were at the bottom. Give live messages a stable history reference or save a fallback offset from the start of the conversation when no marked entry exists.

### [P2] Honor scrolling while the replacement snapshot downloads

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/app-main.ts:701-701`

On a slow reconnect, the old conversation stays interactive, but the response restores the position captured before the request. If the reader scrolls up or presses the bottom button during the download, the rebuild undoes that action even if the new position was already saved. Read the current position before replacing the visible conversation and fetch any missing history if the reader moved above the downloaded range.

### [S1] Clarify when Tau returns to the newest message

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/CHANGELOG.md:17-17`

This entry says reconnecting ends at the newest message even though line 9 promises to restore a reader’s place. Specify that Tau goes to the newest message when the reader was already at the bottom, so the entry describes what users receive (`AGENTS.md:63-64`).

### [S2] Shorten the reading-position changelog entry

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/CHANGELOG.md:9-9`

The entry uses three sentences where `../AGENTS.md:45-46` asks for one or two. Drop the introductory sentence and keep the two outcomes for readers who scrolled up and those who stayed at the bottom.

## Overall assessment

**Verdict:** Patch is incorrect.

**Explanation:** The streaming recovery test passes data that Pi does not send. Reading positions are also lost after ordinary tab switches, in new conversations, and when the reader scrolls during a reconnect.

## Decisions

Each finding was weighed by whether users actually hit it in normal use and how much code or complexity the fix adds.

| Finding | Assessment | Decision |
|---|---|---|
| `[P1]` Recover the streaming reply from data Pi actually sends | Real bug. Pi's RPC mode strips `partial` and omits `message` from `message_update`, so the current recovery branch never runs and the test hid it by casting a fake payload. | **Fix.** Accumulate in-progress `thinking` and `text` deltas on the server, include the partial reply in the snapshot, and test reconnects with real RPC-shaped delta events. |
| `[P1]` Restore the history epoch when returning to a kept tab | Real bug in an everyday flow. Switching from tab A to B and back to A clears `shownHistoryEpoch` and never restores it, so tab A stops saving its reading position until a reload. | **Fix.** Store `historyEpoch` on `ParkedView` in `parkActiveView()` and restore it in `restoreParkedView()`. |
| `[P2]` Save a position for conversations started in an empty tab | Real gap. New conversations have no snapshot-rendered elements with `data-entry`, so scrolling up and reloading loses the reading position completely. | **Fix partly.** When no `data-entry` element exists (and actual messages are rendered), save a fallback position anchored to the first message as `entry: 0, part: 0` with the offset from its top. **Do not** maintain live entry indexes on the client, which is fragile and too complex for the gain. |
| `[P2]` Honor scrolling while the replacement snapshot downloads | Partly real. On a slow mobile reconnect, the old conversation stays interactive, so tapping scroll-to-bottom or scrolling during the download is currently undone when the snapshot arrives. | **Fix partly.** On a reload, re-read the current reading position right before applying the snapshot so scrolling to the bottom or moving within the downloaded range is kept. **Do not** add a second-fetch loop for scrolling above the downloaded range; the snapshot already covers the newest 80 entries, and extra retry loops add race complexity for a narrow window. |
| `[S1]` Clarify when Tau returns to the newest message | Minor wording polish. Clarifying that returning to the newest message applies when the reader was at the bottom keeps `CHANGELOG.md` consistent with the reading-position entry. | **Fix.** |
| `[S2]` Shorten the reading-position changelog entry | Style nitpick, trivial to address. | **Fix.** Drop the opening sentence so the entry stays within two sentences. |

### Implementation notes

- **Streaming snapshot vs. WebSocket deltas (`[P1]` #1):** While the HTTP snapshot downloads, live WebSocket deltas for the same reply can arrive just before or after the snapshot response. Add a per-reply delta counter on the server (included in the snapshot and on `message_update`) so the client skips deltas that are already part of the snapshot text, instead of duplicating tokens until `message_end`.
- **Scope boundary for in-flight tool calls:** Keep server-side streaming recovery scoped to `thinking` and `text` deltas as planned. Do not serialize in-flight tool cards into the snapshot; finished tool calls and results appear at `message_end`.
- **Overlapping reloads (`[P2]` #4):** While updating `selectLiveSession()`, guard against overlapping snapshot fetches for the same tab (e.g. with a request counter) so an older slow response cannot overwrite a newer one.

# Round 2

## Findings

### [P1] Preserve reply events that arrive while the snapshot downloads

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/app-main.ts:2325-2331`

If the server snapshots text through delta 10 and the browser receives delta 11 over WebSocket before the HTTP response arrives, the rebuild discards delta 11 and resets the counter to 10. Delta 12 then follows 10 with a gap. If `message_end` and `agent_settled` arrived during the download, the rebuild can even replace the finished answer with a partial one indefinitely. Buffer and replay events newer than the snapshot, using an ordering marker that covers reply completion as well as deltas. Test both cases with a delayed response.

### [P2] Keep manually expanded tool output in view

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/bottom-follow.ts:185-190`

At the bottom of an idle conversation, open a collapsed tool card just above the final reply. The resize observer treats the expansion as new content and jumps to the bottom, moving the card header and the start of its output above the viewport if the output is tall enough. Suspend following when the reader expands a card so they can read it from the start, while keeping the bottom correction for automatic layout changes.

### [P3] Let session switching continue when saving a position fails

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/reading-position.ts:121-126`

When local storage is nearly full, adding a reading position can throw `QuotaExceededError`. Because `parkActiveView()` saves synchronously before switching tabs, the exception prevents the switch even if replacing the active session ID would fit. Treat position writes and cleanup as best effort so a storage failure cannot interrupt navigation or reconnects.

### [S3] Use plain language in the reading-position assertion

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/test/e2e/reading-position.e2e.ts:216-216`

Replace “an empty-started tab” with “a tab that started empty” so the failure message uses the same plain language as the test name (`AGENTS.md:3-4`).

## Overall assessment

**Verdict:** Patch is incorrect.

**Explanation:** The sequence check skips duplicate deltas but cannot recover newer events discarded by a late snapshot. A reconnect can therefore leave a finished reply incomplete, and automatic scrolling can move expanded output out of view.

## Decisions

| Finding | Assessment | Decision |
|---|---|---|
| `[P1]` Preserve reply events that arrive while the snapshot downloads | Real bug that happens often on mobile reconnects. A large HTTP snapshot takes longer than small WebSocket frames, so deltas arriving during the download are dropped, and if `message_end` and `agent_settled` arrive before the snapshot response, the finished answer is replaced by a partial streaming bubble until a manual reload. | **Fix.** Replace `streamSeq` with a single per-session `eventSeq` incremented for every broadcast event and included in snapshots. While a snapshot download is in flight, buffer incoming conversation events for that tab (still updating tab metadata and keeping the old view scrollable) and replay events with `eventSeq > data.eventSeq` once the snapshot is applied. |
| `[P2]` Keep manually expanded tool output in view | Real regression introduced by `ResizeObserver` in `BottomFollower`. Users sitting at the bottom of an idle or streaming conversation who open a tool card, nested tool call, thinking block, or compaction summary are immediately jumped to the bottom, pushing the opened header and the start of its output out of view. | **Fix.** Stop following when the reader manually expands a collapsible section inside the conversation and that expansion leaves content below the viewport, while keeping automatic height-change following for layout settling, window resizing, and streaming. |
| `[P3]` Let session switching continue when saving a position fails | Theoretical edge case in normal use (Tau stores only a few kilobytes in local storage), though possible if storage is blocked or full. | **Fix.** Wrap `localStorage.setItem` in `savePosition()` and `keepPositionsOf()` in a best-effort `try/catch` (no separate test needed). |
| `[S3]` Use plain language in the reading-position assertion | Pure wording polish in a test assertion message. | **Fix.** Replace `"an empty-started tab"` with `"a tab that started empty"`. |

### Implementation notes

- **Unified ordering (`[P1]`):** Replacing `streamSeq` with `eventSeq` covers `message_update`, `message_end`, `agent_settled`, tool events, and compaction events in one mechanism, and lets `ParkedView` deduplicate missed events with the same sequence number.
- **Avoid side effects on the doomed view during reload (`[P1]`):** While a snapshot download is in flight for the active tab, do not run `handleRPCEvent()` against the pre-snapshot DOM; buffer those events and replay only the ones newer than the snapshot so side effects such as unread counts, stats refreshes, and tool card state are not applied twice.
- **Short conversations (`[P2]`):** Only stop following after a manual expansion when the expanded content actually overflows below the viewport (`scrollHeight - clientHeight - scrollTop > AT_BOTTOM_DISTANCE`), so the scroll-to-bottom button does not appear on short conversations that still fit on screen.
