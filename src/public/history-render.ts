/**
 * History render pre-pass — pure, DOM-free.
 *
 * Turns a session's raw history entries into a flat list of renderable items
 * before any DOM work happens. The key transform: toolResult entries are
 * paired onto their originating toolCall item here, so a toolCall item is
 * self-contained. That lets the renderer draw history in any order (newest
 * chunk first, older chunks later) without ever orphaning a tool result whose
 * card lives in a chunk that has not been rendered yet.
 */

import type { AppMessage, MessageContentBlock, UsageRecord } from './app-types.js';
import type { ToolResult } from './tool-card.js';

export type SessionHistoryEntry = {
  type?: string;
  message?: AppMessage;
  /** Fields of a `compaction` entry. Entries from a session file have no estimate. */
  summary?: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
};

/** A user image: its base64 data, or, from a server snapshot, a link to it. */
export type HistoryImage = { data: string; mimeType: string; url?: string };

/** Where the entry an item came from sits in the session's history. */
type FromEntry = { entry: number };

export type HistoryUserItem = FromEntry & { kind: 'user'; content: string; images?: HistoryImage[] };
export type HistoryAssistantItem = FromEntry & {
  kind: 'assistant';
  content: MessageContentBlock[] | string;
  usage?: UsageRecord;
  /** Final provider error for this reply, shown inside the message. */
  error?: string;
};
export type HistoryToolCallItem = FromEntry & {
  kind: 'toolCall';
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: ToolResult;
  isError?: boolean;
};

/** The divider for a finished compaction, at the point where it happened. */
export type HistoryCompactionItem = FromEntry & {
  kind: 'compaction';
  summary: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
};

export type HistoryItem = HistoryUserItem | HistoryAssistantItem | HistoryToolCallItem | HistoryCompactionItem;

export type HistoryBuildResult = {
  items: HistoryItem[];
  totalCost: number;
  lastInputTokens: number;
  /** True when lastInputTokens is Pi's estimate after a compaction, not usage a reply reported. */
  contextTokensEstimated: boolean;
  lastUsage: UsageRecord | null;
};

/**
 * Mark failed assistant replies that a later assistant reply replaced within
 * the same turn. Pi keeps the failed attempt in the session file while it
 * retries, so reopening the session must not show errors the user never saw
 * as final.
 */
function findRecoveredErrorEntries(entries: SessionHistoryEntry[]): Set<number> {
  const recovered = new Set<number>();
  let laterAssistantReply = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.type !== 'message' || !entry.message) continue;
    const message = entry.message;
    if (message.role === 'user') {
      laterAssistantReply = false;
      continue;
    }
    if (message.role !== 'assistant') continue;
    if (message.stopReason === 'error' && laterAssistantReply) recovered.add(index);
    laterAssistantReply = true;
  }
  return recovered;
}

/** `start` is where `entries` begins in the session's history. */
export function buildHistoryItems(entries: SessionHistoryEntry[], start = 0): HistoryBuildResult {
  const items: HistoryItem[] = [];
  const toolCallItems = new Map<string, HistoryToolCallItem>();
  const recoveredErrorEntries = findRecoveredErrorEntries(entries);
  let totalCost = 0;
  let lastInputTokens = 0;
  let contextTokensEstimated = false;
  let lastUsage: UsageRecord | null = null;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.type === 'compaction') {
      items.push({
        entry: start + index,
        kind: 'compaction',
        summary: typeof entry.summary === 'string' ? entry.summary : '',
        ...(typeof entry.tokensBefore === 'number' ? { tokensBefore: entry.tokensBefore } : {}),
        ...(typeof entry.estimatedTokensAfter === 'number' ? { estimatedTokensAfter: entry.estimatedTokensAfter } : {}),
      });
      // Usage from before the compaction no longer describes the context.
      lastInputTokens = typeof entry.estimatedTokensAfter === 'number' ? entry.estimatedTokensAfter : 0;
      contextTokensEstimated = lastInputTokens > 0;
      continue;
    }
    if (entry.type !== 'message') continue;

    const msg = entry.message;
    if (!msg) continue;

    if (msg.role === 'user') {
      const content =
        typeof msg.content === 'string'
          ? msg.content
          : (msg.content || [])
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
      const images = Array.isArray(msg.content)
        ? msg.content
            .filter((b) => b.type === 'image')
            .map((b) => ({
              data: b.source?.data || b.data || '',
              mimeType: b.mimeType || b.source?.media_type || b.media_type || 'image/png',
              ...(typeof b.url === 'string' ? { url: b.url } : {}),
            }))
        : [];
      if (content || images.length > 0) {
        items.push({ entry: start + index, kind: 'user', content: content || '', images: images.length > 0 ? images : undefined });
      }
    } else if (msg.role === 'assistant') {
      const blocks = (msg.content as MessageContentBlock[]) || [];
      const textBlocks = blocks.filter((b) => b.type === 'text');
      const thinkingBlocks = blocks.filter((b) => b.type === 'thinking');
      const contentBlocks = blocks.filter((b) => b.type === 'text' || b.type === 'thinking');
      const text = textBlocks.map((b) => b.text).join('\n');
      const error = msg.stopReason === 'error' && !recoveredErrorEntries.has(index)
        ? (msg.errorMessage || 'Request failed')
        : undefined;

      if (text || thinkingBlocks.length > 0 || error) {
        items.push({
          entry: start + index,
          kind: 'assistant',
          content: contentBlocks.length > 0 ? contentBlocks : text,
          usage: msg.usage,
          ...(error ? { error } : {}),
        });

        if (msg.usage?.cost?.total) {
          totalCost += msg.usage.cost.total;
        }
        if (msg.usage?.input) {
          lastInputTokens = msg.usage.input + (msg.usage.cacheRead || 0);
          contextTokensEstimated = false;
          lastUsage = msg.usage;
        }
      }

      for (const tc of blocks) {
        if (tc.type !== 'toolCall') continue;
        const item: HistoryToolCallItem = {
          entry: start + index,
          kind: 'toolCall',
          toolCallId: String(tc.id || ''),
          toolName: String(tc.name || ''),
          args: tc.arguments || {},
        };
        items.push(item);
        toolCallItems.set(item.toolCallId, item);
      }
    } else if (msg.role === 'toolResult') {
      // Attach the result to its toolCall item instead of emitting an item of
      // its own; unmatched results are dropped, matching the old behavior of
      // addHistoryResult() silently ignoring unknown toolCallIds.
      const item = toolCallItems.get(msg.toolCallId ?? '');
      if (item) {
        item.result = {
          content: (msg.content as MessageContentBlock[]) || [],
          ...(msg.nestedCalls ? { nestedCalls: msg.nestedCalls } : {}),
        };
        item.isError = msg.isError ?? false;
      }
    }
  }

  return { items, totalCost, lastInputTokens, contextTokensEstimated, lastUsage };
}
