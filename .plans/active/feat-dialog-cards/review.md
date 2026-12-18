## Findings

### [P2] Show long pending commands from the start when opening a tab

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/dialogs.ts:164-168`

When a snapshot contains history and a tall pending request, `applyLiveSessionSnapshot` schedules the card reveal before `renderSessionHistory` schedules its own scroll. With no saved reading position, `app-main.ts:2620-2621` then scrolls to the bottom unconditionally, leaving the approval buttons visible but the title and start of the command offscreen. Coordinate the two scrolls so the card reveal runs after history placement and still respects a saved reading position.

### [P2] Keep follow-up focus in the session that received the answer

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/dialogs.ts:165-167`

Answer a card in one tab and switch within five seconds to another tab with a pending input or editor. The shared `lastAnsweredAt` makes that unrelated field take focus, which can scroll the reader away from the restored position and redirect typing. Clear the follow-up timestamp when the shown session changes, or associate it with the session that received the answer.

### [S1] Describe when the jump bar appears

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/CHANGELOG.md:13-13`

With two waiting cards, scrolling one offscreen does not show the bar while the other remains visible. Say here and in `MOBILE.md:30` that the bar appears when all cards are out of view and jumps to the first one. Keep the changelog entry to one or two short sentences (`../AGENTS.md:45-46`).

### [S1] Account for local expiry in the card dismissal comment

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/src/public/dialogs.ts:65-69`

The comment says only a change to the server list can remove a card. If the socket is down, `expire()` still removes the card at the server-provided deadline. Describe both dismissal paths so the comment matches the behavior (`AGENTS.md:12-13`).

### [S2] Test the card layout without fixing the number of children

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/test/e2e/permission-dialog.e2e.ts:584-588`

Requiring exactly three direct children makes a harmless addition such as a help message fail the phone layout test. Check the order and bounds of the title, content and buttons without asserting an incidental child count (`AGENTS.md:80-81`).

### [S2] Remove the unused primary button styles

**Location:** `/home/milanglacier/Desktop/personal-projects/pi-extensions/pi-tau-web-server/public/style.css:2685-2690`

Removing the shared dialog selectors leaves this block and its hover and disabled rules targeting only `.btn-primary`. No markup or script uses that class; the cards and forms use `.primary-btn`. Remove the unused rules to avoid maintaining two apparent button styles (`.agents/skills/review-style/SKILL.md:53-54`).

## Overall assessment

**Verdict:** Patch is incorrect.

**Explanation:** Opening a session can skip the start of a pending permission request, and answering a card can move focus into an unrelated tab. The browser tests cover live arrival and same-tab follow-ups but miss these two cases.

## Decisions

### P2: Show long pending commands from the start when opening a tab

**Decision:** Do not fix as proposed. Remove the special scroll instead.

Reproduced on a phone viewport: when a tab opens with history and a tall
pending request, the history placement scrolls to the bottom after the card
reveal, so the Yes/No buttons and the end of the command show, and the title
and the start of the command are above the view. A request that arrived live
was instead scrolled to its top.

We do not treat the bottom view as wrong. A reader who was at the bottom sees
the bottom, as with any other tall content, and scrolls up to read the whole
command. The real problem is that the two paths disagree. Make them agree by
removing the special case: a new card no longer scrolls the view to its top or
stops following. A tall card arriving live now shows its end, like a card in a
tab that is opened. The jump bar still scrolls to the top of the first card.
Update the phone long-command test and the `reveal` comment to match.

### P2: Keep follow-up focus in the session that received the answer

**Decision:** Fix.

Reproduced: answering a card in tab A and switching within five seconds to tab
B, which has a pending input or editor request, focuses B's field. On a phone
this opens the keyboard and can scroll the view, which goes against the rule
that a card takes focus only as a follow-up to an answer. The case is rare and
harmless, but the fix is small: forget the last answer when the shown session
changes, so only a follow-up in the same tab takes focus. No regression test,
because the bug never shipped.

### Style findings

**Decision:** Fix all four: describe when the jump bar appears in
`CHANGELOG.md` and `MOBILE.md` and shorten the changelog entry, describe local
expiry in the card dismissal comment, drop the exact child count from the
phone layout test, and remove the unused `.btn-primary` styles.
