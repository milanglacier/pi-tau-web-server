import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { TestContext } from 'node:test';
import type { Page } from 'playwright';
import type { JsonAgentSessionEvent } from '@earendil-works/pi-coding-agent';
import {
  setupHistoryE2E,
  skipUnlessBrowser,
  openPage,
  openNestedPage,
  sessionItemSelector,
  assertNoPageErrors,
  writeSession,
  liveManager,
} from './history-harness.ts';

// Real-browser tests of where the view is after the conversation is built
// again: when a session opens, when the connection drops and returns, and
// when the page is loaded again.

setupHistoryE2E();

// Replies many screens tall, as real ones are. History items off screen are
// laid out at a small estimated height, so short replies would hide any
// mistake in handling the difference.
function writeLongChat(name: string, rounds: number) {
  const entries: Array<Record<string, unknown>> = [
    { type: 'session', id: name, timestamp: '2026-01-04T00:00:00.000Z', cwd: os.tmpdir() },
  ];
  for (let i = 0; i < rounds; i++) {
    entries.push({ type: 'message', message: { role: 'user', content: `${name}-user-${i}` } });
    const paragraphs = Array.from({ length: 20 }, (_, p) => `${name}-asst-${i} paragraph ${p}. `.repeat(10));
    entries.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: paragraphs.join('\n\n') }] } });
  }
  return writeSession(`${name}.jsonl`, entries);
}

function distanceFromBottom(page: Page) {
  return page.evaluate(() => {
    const el = document.getElementById('messages')!;
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  });
}

// The item at the top of the view, and how far the view starts below its top.
function topOfView(page: Page) {
  return page.evaluate(() => {
    const container = document.getElementById('messages')!;
    const top = container.getBoundingClientRect().top;
    const item = [...container.children].find(child => child.getBoundingClientRect().bottom > top + 1)!;
    return { text: (item.textContent || '').trim().slice(0, 30), offset: Math.round(top - item.getBoundingClientRect().top) };
  });
}

async function assertAtPosition(page: Page, expected: { text: string; offset: number }, when: string) {
  const sameItem = async () => {
    const now = await topOfView(page);
    return now.text === expected.text && Math.abs(now.offset - expected.offset) <= 2;
  };
  const deadline = Date.now() + 5000;
  while (!(await sameItem()) && Date.now() < deadline) await page.waitForTimeout(50);
  // Older history is still being added above, which must not move the view.
  await page.waitForTimeout(300);
  assert.ok(await sameItem(), `the view moved ${when}: ${JSON.stringify(await topOfView(page))}, not ${JSON.stringify(expected)}`);
  assert.equal(await page.locator('#scroll-bottom-btn:not(.hidden)').count(), 1);
}

// Marks the shown conversation, so a test can tell when it was built again.
const markConversation = (page: Page) => page.evaluate(() => {
  (document.querySelector('#messages > *') as HTMLElement).dataset.before = 'yes';
});
const waitForRebuild = (page: Page) => page.waitForFunction(() =>
  document.querySelector('#messages > .message') && !document.querySelector('#messages > [data-before]'));

function dropConnections() {
  for (const client of liveManager.clients) client.terminate();
}

test('opening a session of long replies ends at the bottom', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const file = writeLongChat('long-open', 30);
  const { page, errors } = await openPage(t);
  await page.click(sessionItemSelector(file));
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('long-open-user-0'));
  await page.waitForTimeout(300);
  assert.ok(await distanceFromBottom(page) <= 1, 'the view stopped above the bottom');
  assert.match((await topOfView(page)).text, /long-open-asst-29/);
  await assertNoPageErrors(errors);
});

test('a reader who scrolled up is at the same place after the connection returns and after the page loads again', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  // The reader stops further back than the part of the history a session
  // opens with.
  const file = writeLongChat('long-return', 60);
  const { page } = await openPage(t);
  await page.click(sessionItemSelector(file));
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('long-return-user-0'));
  await page.evaluate(() => {
    const container = document.getElementById('messages')!;
    container.style.scrollBehavior = 'auto';
    document.querySelectorAll('#messages > .message.assistant')[5].scrollIntoView();
    container.scrollTop += 700;
  });
  await page.waitForSelector('#scroll-bottom-btn:not(.hidden)');
  await page.waitForTimeout(400);
  const before = await topOfView(page);
  assert.match(before.text, /long-return-asst-5/);

  await markConversation(page);
  dropConnections();
  await waitForRebuild(page);
  await assertAtPosition(page, before, 'when the connection returned');

  await page.reload();
  await page.waitForSelector('#messages > .message');
  await assertAtPosition(page, before, 'when the page loaded again');
});

test('a reply that is streaming when the connection returns shows its text from the start', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const { page, errors, session } = await openNestedPage(t);
  const usage = {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const sendEvent = (event: JsonAgentSessionEvent) => session.handleEvent(event as Record<string, unknown>);
  const sendTextDelta = (delta: string) => sendEvent({
    type: 'message_update',
    usage,
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
  });
  sendEvent({
    type: 'message_start',
    message: {
      role: 'assistant', content: [], api: 'anthropic-messages', provider: 'anthropic',
      model: 'claude-sonnet-4-5', usage, stopReason: 'stop', timestamp: Date.now(),
    },
  });
  sendTextDelta('reply-start ');
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('reply-start'));

  await markConversation(page);
  dropConnections();
  sendTextDelta('reply-middle ');
  await waitForRebuild(page);
  await page.waitForFunction(() =>
    document.querySelector('#messages > .message:last-of-type')?.textContent?.includes('reply-start reply-middle'));
  sendTextDelta('reply-end');
  await page.waitForFunction(() =>
    document.querySelector('#messages > .message:last-of-type')?.textContent?.includes('reply-start reply-middle reply-end'));
  const text = await page.locator('#messages > .message').last().textContent();
  assert.equal(text?.match(/reply-middle/g)?.length, 1);
  await assertNoPageErrors(errors);
});

test('returning to a kept tab still saves a later reading position across reloads', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const fileA = writeLongChat('kept-tab-a', 20);
  const fileB = writeLongChat('kept-tab-b', 4);
  const { page, errors } = await openPage(t);
  await page.click(sessionItemSelector(fileA));
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('kept-tab-a-user-0'));
  await page.click(sessionItemSelector(fileB));
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('kept-tab-b-user-0'));

  // Switch back to tab A from the tab bar so it restores from the kept view.
  const tabAId = liveManager.findBySessionFile(fileA)!.id;
  await page.locator(`.live-tab[data-session-id="${tabAId}"]`).click();
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('kept-tab-a-asst-19'));
  await page.evaluate(() => {
    const container = document.getElementById('messages')!;
    container.style.scrollBehavior = 'auto';
    document.querySelectorAll('#messages > .message.assistant')[4].scrollIntoView();
    container.scrollTop += 400;
  });
  await page.waitForSelector('#scroll-bottom-btn:not(.hidden)');
  await page.waitForTimeout(300);
  const expected = await topOfView(page);
  assert.match(expected.text, /kept-tab-a-asst-4/);

  await page.reload();
  await page.waitForSelector('#messages > .message');
  await assertAtPosition(page, expected, 'after reloading a kept tab');
  await assertNoPageErrors(errors);
});

test('a reader who scrolled up in a conversation started in an empty tab keeps their place across reloads', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const { page, errors } = await openPage(t);
  const session = await liveManager.create({ cwd: os.tmpdir() });
  await page.locator(`.live-tab[data-session-id="${session.id}"]`).click();
  await page.waitForSelector('#messages > .welcome');

  for (let i = 0; i < 6; i++) {
    session.handleEvent({ type: 'message_start', message: { role: 'user', content: `fresh-user-${i}` } });
    const body = Array.from({ length: 12 }, (_, p) => `fresh-asst-${i} paragraph ${p}. `.repeat(8)).join('\n\n');
    session.handleEvent({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: body }] } });
  }
  // The last reply can appear before the view scrolls to the bottom.
  await page.waitForFunction(() => {
    const el = document.getElementById('messages')!;
    return el.textContent!.includes('fresh-asst-5')
      && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
  });

  await page.evaluate(() => {
    const container = document.getElementById('messages')!;
    container.style.scrollBehavior = 'auto';
    document.querySelectorAll('#messages > .message.assistant')[1].scrollIntoView();
    container.scrollTop += 300;
  });
  await page.waitForSelector('#scroll-bottom-btn:not(.hidden)');
  await page.waitForTimeout(300);
  const expected = await topOfView(page);
  assert.match(expected.text, /fresh-asst-1/);

  await page.reload();
  await page.waitForSelector('#messages > .message');
  await assertAtPosition(page, expected, 'after reloading a tab that started empty');
  await assertNoPageErrors(errors);
});

test('events that arrive while a delayed snapshot downloads are preserved, including reply completion', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const { page, errors, session } = await openNestedPage(t);
  const usage = {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const sendEvent = (event: Record<string, unknown>) => session.handleEvent(event);
  const sendTextDelta = (delta: string) => sendEvent({
    type: 'message_update',
    usage,
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
  });

  // Hold the next snapshot response after the server generates it so WebSocket
  // events arrive while the HTTP response is still in flight.
  const holdNextSnapshot = () => {
    let markFetched!: () => void;
    let release!: () => void;
    const fetched = new Promise<void>(resolve => { markFetched = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const pattern = `**/api/live-sessions/${session.id}/snapshot*`;
    const install = page.route(pattern, async route => {
      const response = await route.fetch();
      markFetched();
      await released;
      await route.fulfill({ response });
      await page.unroute(pattern);
    });
    return { install, fetched, release };
  };

  sendEvent({ type: 'agent_start' });
  sendEvent({
    type: 'message_start',
    message: {
      role: 'assistant', content: [], api: 'anthropic-messages', provider: 'anthropic',
      model: 'claude-sonnet-4-5', usage, stopReason: 'stop', timestamp: Date.now(),
    },
  });
  sendTextDelta('part-1 ');
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('part-1'));

  // Delta arriving while the snapshot downloads must not be lost.
  const firstHold = holdNextSnapshot();
  await firstHold.install;
  await markConversation(page);
  dropConnections();
  await firstHold.fetched;
  sendTextDelta('part-2 ');
  await page.waitForTimeout(80);
  firstHold.release();
  await waitForRebuild(page);
  sendTextDelta('part-3 ');
  await page.waitForFunction(() =>
    document.querySelector('#messages > .message:last-of-type')?.textContent?.includes('part-1 part-2 part-3'));
  assert.equal((await page.locator('#messages > .message').last().textContent())?.match(/part-2/g)?.length, 1);

  // Reply completion arriving while the snapshot downloads must not be
  // replaced by the older partial streaming reply.
  const secondHold = holdNextSnapshot();
  await secondHold.install;
  await markConversation(page);
  dropConnections();
  await secondHold.fetched;
  sendTextDelta('part-4');
  sendEvent({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'part-1 part-2 part-3 part-4' }],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      usage,
      stopReason: 'stop',
      timestamp: Date.now(),
    },
  });
  sendEvent({ type: 'agent_settled' });
  await page.waitForTimeout(80);
  secondHold.release();
  await waitForRebuild(page);

  await page.waitForFunction(() => {
    const last = document.querySelector('#messages > .message:last-of-type');
    return last?.textContent?.includes('part-1 part-2 part-3 part-4')
      && !last.querySelector('.message-content.streaming');
  });
  assert.equal(await page.locator('#typing-indicator.hidden').count(), 1);
  await assertNoPageErrors(errors);
});

test('expanding a tool card or thinking block while at the bottom keeps it in view', async (t: TestContext) => {
  if (skipUnlessBrowser(t)) return;
  const entries: Array<Record<string, unknown>> = [
    { type: 'session', id: 'manual-expand', timestamp: '2026-01-04T00:00:00.000Z', cwd: os.tmpdir() },
  ];
  for (let i = 0; i < 6; i++) {
    entries.push({ type: 'message', message: { role: 'user', content: `expand-user-${i}` } });
    const body = Array.from({ length: 6 }, (_, p) => `expand-asst-${i} paragraph ${p}. `.repeat(8)).join('\n\n');
    entries.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: body }] } });
  }
  const longOutput = Array.from({ length: 80 }, (_, line) => `tool output line ${line}`).join('\n');
  const longThinking = Array.from({ length: 40 }, (_, line) => `thinking line ${line}`).join('\n');
  entries.push(
    { type: 'message', message: { role: 'user', content: 'run the check' } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_expand_1', name: 'bash', arguments: { command: 'npm test' } }] } },
    { type: 'message', message: { role: 'toolResult', toolCallId: 'call_expand_1', toolName: 'bash', content: [{ type: 'text', text: longOutput }], isError: false } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'thinking', thinking: longThinking }, { type: 'text', text: 'All checks passed.' }] } },
  );
  const file = writeSession('manual-expand.jsonl', entries);
  const { page, errors } = await openPage(t);
  await page.click(sessionItemSelector(file));
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('All checks passed.'));
  await page.waitForTimeout(200);
  assert.ok(await distanceFromBottom(page) <= 1, 'should start at the bottom');

  const headerTop = () => page.evaluate(() => {
    const container = document.getElementById('messages')!.getBoundingClientRect().top;
    const header = document.querySelector('.tool-card-header')!.getBoundingClientRect().top;
    return Math.round(header - container);
  });
  const beforeHeaderTop = await headerTop();
  assert.ok(beforeHeaderTop >= 0, 'tool card header should be visible before expanding');
  await page.locator('.tool-card-header').click();
  await page.waitForTimeout(150);
  const afterHeaderTop = await headerTop();
  assert.ok(Math.abs(afterHeaderTop - beforeHeaderTop) <= 2,
    `expanding the tool card moved its header from ${beforeHeaderTop} to ${afterHeaderTop}`);
  assert.equal(await page.locator('#scroll-bottom-btn:not(.hidden)').count(), 1);

  // Return to the bottom, then open the final reply's collapsed thinking block.
  await page.locator('#scroll-bottom-btn').click();
  await page.waitForFunction(() => {
    const el = document.getElementById('messages')!;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
  });
  const thinkingTop = () => page.evaluate(() => {
    const container = document.getElementById('messages')!.getBoundingClientRect().top;
    const toggle = document.querySelector('.thinking-toggle')!.getBoundingClientRect().top;
    return Math.round(toggle - container);
  });
  const beforeThinkingTop = await thinkingTop();
  assert.ok(beforeThinkingTop >= 0, 'thinking toggle should be visible before expanding');
  await page.locator('.thinking-toggle').click();
  await page.waitForTimeout(150);
  const afterThinkingTop = await thinkingTop();
  assert.ok(Math.abs(afterThinkingTop - beforeThinkingTop) <= 2,
    `expanding the thinking block moved its toggle from ${beforeThinkingTop} to ${afterThinkingTop}`);
  assert.equal(await page.locator('#scroll-bottom-btn:not(.hidden)').count(), 1);
  await assertNoPageErrors(errors);
});
