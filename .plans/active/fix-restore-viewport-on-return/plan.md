# Keep the reading position when the reader comes back to Tau

## Problem

On a phone, the reader leaves Tau and comes back: the phone sleeps and wakes,
or the browser is closed and opened again. The conversation then shows a
place the reader never was. It happens most while a reply is streaming.

## What happens

Every return rebuilds the conversation from the server. The page clears the
conversation, downloads a snapshot, and builds it again. Three separate
faults sit on that path.

1. **The rebuilt view does not reach the bottom.** The rebuild paints the
   newest 30 items and jumps to the bottom once. History items that are off
   screen are laid out at an estimated 60px each, so the jump lands on the
   bottom of the estimate. The items then take their real height and grow
   downward, and the view stays where it was. In a session of 120 long
   replies the view stopped about 94000px above the bottom, on reply 107 of
   119, with the scroll-to-bottom button hidden. This has shipped since
   v1.1.0, and only in browsers with native scroll anchoring (Chrome,
   Firefox), because only they use the estimated heights.
2. **The reading position is not kept.** A reader who had scrolled up lands
   at the bottom after the rebuild. Nothing records where they were, so
   closing and reopening the browser loses it too.
3. **A streaming reply loses its beginning.** The snapshot holds finished
   messages only. After a reconnect in the middle of a reply, the page shows
   only the text that arrives from then on, until the reply ends. The text
   the reader was looking at is gone.

While text streams, each new piece moves the view to the bottom again, so
fault 1 corrects itself. During a long tool run nothing arrives, and the view
stays in the wrong place.

## Decisions

- A saved reading position never expires. A reader who left while scrolled
  up returns to that place, however long ago they left.
- A reader who left at the bottom returns to the newest content.
- The reader's phone browser is Chrome, the engine where fault 1 reproduces.

## Fix

1. **Stay at the bottom while following.** While the view follows the
   conversation, any change in the height of its content moves it to the
   bottom again, not only a streamed update.
2. **Remember the reading position.** When the view is not at the bottom,
   record which history entry is at the top of the view and how far into it
   the view starts. Pixel positions do not survive a rebuild; the entry does.
   Save it in the browser, one position for each tab.
3. **Return to it after a rebuild.** Ask the server for a snapshot that
   reaches back to the saved entry, build the conversation from that entry
   on before the first paint, scroll to it, and do not follow. Hold the
   position while item heights settle, and let any input from the reader take
   over.
4. **Do not clear the page while the snapshot downloads.** On a reload of the
   shown tab, keep the old conversation on screen until the new one replaces
   it.
5. **Show the whole streaming reply.** Each streamed update from Pi carries
   the reply so far. A page that joins a reply in the middle takes its text
   from there.

The same path covers waking the phone, reopening the browser, and returning
to a tab whose kept view was dropped.

## Limits

- A reader far up a very long session waits for everything from their
  position to the end to be built before the first paint.
- A position inside content that arrived live, after the last rebuild, is
  recorded as a distance from the last history entry above it. It is exact
  only if the rebuilt content has the same height.

## Tests

- A regression test for fault 1: opening a session of long messages ends at
  the bottom.
- A test that a reader who scrolled up sees the same message at the top of
  the view after the connection drops and returns, and after a page reload.
