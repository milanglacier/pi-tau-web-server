# Changelog

## [Unreleased]

### Added

- Typing `@` in the chat input suggests files and folders, and typing `/` at the start suggests Pi's extension commands, prompt templates, and skills, plus Tau's own commands.
- Pi's terminal-only commands such as `/settings` are no longer sent to the model as text. Tau keeps them in the input and explains why.
- If you had scrolled up, you return to the same message after the phone wakes, the connection returns, or you close and reopen the browser. If you were at the bottom, you see the newest content.

### Changed

- Extension questions and permission requests appear as cards at the end of the conversation instead of a popup over the page. You can scroll and read the conversation while you decide, every waiting request is shown at once, and a long command no longer pushes the Yes/No buttons out of reach on phones. When a card is out of view, a bar above the chat input takes you back to it.

### Removed

- The file browser sidebar. Use `@` in the chat input to reference files.

### Fixed

- Opening a session with long replies, or reconnecting when you were at the bottom, ends at the newest message. Before, the view could stop far above it, at a place you had never been.
- A reply that is streaming when the connection returns shows its text from the start, instead of only the part that arrives afterwards.
- Scrolling up while a reply is streaming now works on the first try, on both mouse and touch, instead of snapping back to the bottom with each new line. The view follows the reply again once you scroll back to the bottom, press the scroll-to-bottom button, or send a message.
- Code blocks inside list items and quotes show as code instead of a `%%CODEBLOCK_N%%` mark, and code blocks with `~~~` fences or languages such as `c++` render as code.
- Numbered lists keep their numbering when items are separated by blank lines, code blocks, or extra paragraphs, and those code blocks and paragraphs stay inside their item.

## [1.2.1] - 2026-11-03

### Changed

- Switching back to a tab you already opened shows its conversation almost at once, at the same scroll position, including anything that arrived while it was hidden.
- Large sessions open much faster, including over a phone connection, and no longer freeze the page while they load.
- A history with images downloads far less data, and images in tool results show as images instead of long text.

## [1.2.0] - 2026-11-02

### Added

- Every open session appears at the top of its project with a green dot, and projects with open sessions move to the top of the sidebar.

### Fixed

- Every compaction appears in the transcript from start to finish, `/compact` runs compaction instead of reaching the model, and the auto-compaction setting changes Pi's real setting.
- A message queued before automatic compaction starts stays queued until the original reply finishes.
- HTML in assistant replies and compaction summaries is shown as text, and Markdown links, images, and nested Markdown no longer run scripts.
- Session titles in the sidebar are shown as plain text, and new sessions stay highlighted before Pi reports their file paths.

## [1.1.10] - 2026-10-25

### Added

- `--pi-command` and `TAU_PI_COMMAND` run a different Pi executable, such as a fork like pi-bolt.

## [1.1.9] - 2026-10-25

### Added

- The sidebar shows the 10 newest sessions per project with a "Show all" row, and each project has a + button that opens the New Tau Tab popup with that project filled in.

### Fixed

- The open session stays visible when live tabs change, and message matches survive deleting a session.

## [1.1.8] - 2026-10-19

### Fixed

- Provider errors appear in the chat where the reply stopped and stay visible when the session is reopened, while retries show progress instead of hiding the failure.

## [1.1.7] - 2026-10-19

### Added

- Built-in bash, edit, read, and write calls render in readable task-specific views instead of raw JSON, including when nested inside codemode.

### Fixed

- Long file paths wrap instead of hiding the file name or pushing Copy code out of view.

## [1.1.5] - 2026-10-16

### Added

- The New Tau Tab popup suggests directories and models while you type, without replacing the text already entered.

### Fixed

- Suggestions stay tied to the current input, so Tab cannot replace newer text with an unrelated path.

## [1.1.3] - 2026-10-14

### Fixed

- Streamed thinking stays inside the thinking block when an assistant message ends without visible text.

## [1.1.2] - 2026-10-01

### Added

- codemode calls render as highlighted JavaScript, and nested tool calls appear inside their parent card in live sessions and saved history.

### Changed

- Supports Pi 1.x.

## [1.1.0] - 2026-09-21

### Breaking Changes

- Requires Pi 0.86 or newer.

### Changed

- Opening a large session shows the newest messages immediately and fills in older history progressively without moving the reading position, including in Safari.

### Fixed

- Queued instructions keep their order across reconnects and no longer lock a session or run twice when a dispatch or completion event is lost.
- An unanswered permission dialog can be answered from another browser or after a reconnect, and Abort stops a waiting turn instead of claiming success.
- Running Tau from its package directory starts the server, and importing Tau from standard input no longer crashes.

## [1.0.14] - 2026-07-24

### Changed

- Supports Pi up to 0.89.

## [1.0.13] - 2026-07-21

### Changed

- Supports Pi 0.81.

### Fixed

- The Enter key that confirms an input-method composition commits the composed text instead of sending the message, and global shortcuts no longer fire while composing.
- The tab bar and model picker show the session's real model as soon as a tab is created or resumed.

## [1.0.9] - 2026-07-17

### Added

- Initial release as a standalone web server for Pi. It runs multiple live Pi RPC sessions in parallel in one browser page, with a saved-session browser and search, a session tree for branching, mobile support, and optional HTTP Basic Auth.
