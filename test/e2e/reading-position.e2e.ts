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
  const { page, errors, broadcast } = await openNestedPage(t);
  const update = (delta: string, text: string) => broadcast({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  } as unknown as JsonAgentSessionEvent);
  broadcast({ type: 'message_start', message: { role: 'assistant', content: [] } } as unknown as JsonAgentSessionEvent);
  update('reply-start ', 'reply-start ');
  await page.waitForFunction(() => document.getElementById('messages')!.textContent!.includes('reply-start'));

  await markConversation(page);
  dropConnections();
  await waitForRebuild(page);
  update('reply-end', 'reply-start reply-middle reply-end');
  await page.waitForFunction(() =>
    document.querySelector('#messages > .message:last-of-type')?.textContent?.includes('reply-start reply-middle reply-end'));
  await assertNoPageErrors(errors);
});
