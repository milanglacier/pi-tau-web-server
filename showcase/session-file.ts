import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { OpenSession, SavedSession, Step } from './scene.ts';

// Writes a made-up session in Pi's session file format.

/** Dollars per million tokens, used for the costs in saved sessions. */
const PRICES: Record<string, { api: string; input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'anthropic/claude-opus-5-6': { api: 'anthropic-messages', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'anthropic/claude-sonnet-5-6': { api: 'anthropic-messages', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'anthropic/claude-haiku-5-5': { api: 'anthropic-messages', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'openai/gpt-6.2-sol': { api: 'openai-responses', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'openai/gpt-6.3-astra': { api: 'openai-responses', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  'google/gemini-4-neon': { api: 'google-generative-ai', input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
  'openrouter/z-ai/glm-5.4': { api: 'openai-completions', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
};

/** Tokens in the context before the first prompt: the system prompt and tools. */
const FIRST_CONTEXT = 6_000;

const hex = (text: string, length: number) => crypto.createHash('sha256').update(text).digest('hex').slice(0, length);

/** Splits `provider/id` at the first slash. The id itself can contain slashes. */
export function splitModel(model: string) {
  const slash = model.indexOf('/');
  return { provider: model.slice(0, slash), id: model.slice(slash + 1) };
}

function startTime(session: SavedSession | OpenSession, now: number) {
  if ('minutesAgo' in session) return now - session.minutesAgo * 60_000;
  const [hours, minutes] = session.time.split(':').map(Number);
  const date = new Date(now);
  date.setDate(date.getDate() - session.daysAgo);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
}

/** How long the agent takes to write a step. */
function writingMs(step: Step) {
  const chars = (step.thinking?.length || 0) + (step.text?.length || 0) + JSON.stringify(step.tool?.args || {}).length;
  return 2_000 + chars * 12;
}

/**
 * Writes the session into Pi's session directory for `cwd`. `turnEnds` gives
 * the entry id of the last message of every turn that has an `id`.
 */
export function writeSession(session: SavedSession | OpenSession, cwd: string, sessionsDir: string, now = Date.now()) {
  const { provider, id: modelId } = splitModel(session.model);
  const price = PRICES[session.model];
  if (!price) throw new Error(`No price for ${session.model} in showcase/session-file.ts`);
  let clock = startTime(session, now);
  const started = clock;
  const key = `${cwd.split(path.sep).pop()}:${started}:${session.name || ''}`;
  const uuid = hex(key, 32).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');
  const iso = () => new Date(clock).toISOString();

  const entries: Array<Record<string, unknown>> = [{ type: 'session', version: 3, id: uuid, timestamp: iso(), cwd }];
  let parentId: string | null = null;
  const add = (entry: Record<string, unknown>) => {
    const id = hex(`${key}:${entries.length}`, 8);
    entries.push({ ...entry, id, parentId, timestamp: iso() });
    parentId = id;
    return id;
  };
  const addMessage = (message: Record<string, unknown>) => add({ type: 'message', message: { ...message, timestamp: clock } });

  add({ type: 'model_change', provider, modelId });
  add({ type: 'thinking_level_change', thinkingLevel: session.thinking });
  if (session.name) add({ type: 'session_info', name: session.name });

  // The context grows evenly up to the next compaction, or up to the
  // session's final size.
  const segments: Array<{ target: number; steps: number }> = [{ target: session.context, steps: 0 }];
  for (const part of session.parts) {
    if ('compaction' in part) {
      segments[segments.length - 1].target = part.compaction.tokensBefore;
      segments.push({ target: session.context, steps: 0 });
    } else segments[segments.length - 1].steps += part.steps.length;
  }
  let context = FIRST_CONTEXT;
  let growth = (segments[0].target - context) / segments[0].steps;
  let segment = 0;

  const addStep = (step: Step, callId: string) => {
    clock += writingMs(step);
    const content: Array<Record<string, unknown>> = [];
    if (step.thinking) content.push({ type: 'thinking', thinking: step.thinking });
    if (step.text) content.push({ type: 'text', text: step.text });
    if (step.tool) content.push({ type: 'toolCall', id: callId, name: step.tool.name, arguments: step.tool.args });
    const output = Math.ceil(JSON.stringify(content).length / 4);
    const cacheRead = Math.round(context);
    context += growth;
    const totalTokens = Math.round(context);
    const fresh = Math.max(0, totalTokens - cacheRead - output);
    const cacheWrite = price.cacheWrite ? Math.round(fresh * 0.9) : 0;
    const input = fresh - cacheWrite;
    const cost = {
      input: input * price.input / 1e6, output: output * price.output / 1e6,
      cacheRead: cacheRead * price.cacheRead / 1e6, cacheWrite: cacheWrite * price.cacheWrite / 1e6,
    };
    addMessage({
      role: 'assistant', content, api: price.api, provider, model: modelId, thinkingLevel: session.thinking,
      usage: { input, output, cacheRead, cacheWrite, totalTokens, cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite } },
      stopReason: step.tool ? 'toolUse' : 'stop',
    });
    if (!step.tool) return;
    clock += 1_500;
    addMessage({
      role: 'toolResult', toolCallId: callId, toolName: step.tool.name,
      content: [{ type: 'text', text: step.tool.output }], isError: !!step.tool.failed,
    });
  };

  const turnEnds = new Map<string, string>();
  for (const part of session.parts) {
    if ('compaction' in part) {
      clock += 25_000;
      const { summary, tokensBefore, tokensAfter } = part.compaction;
      add({ type: 'compaction', summary, tokensBefore, estimatedTokensAfter: tokensAfter, firstKeptEntryId: parentId });
      segment++;
      context = tokensAfter;
      growth = (segments[segment].target - context) / segments[segment].steps;
      continue;
    }
    if (part.after) {
      const from = turnEnds.get(part.after);
      if (!from) throw new Error(`No turn "${part.after}" in session "${session.name}"`);
      parentId = from;
    }
    clock += 40_000;
    addMessage({ role: 'user', content: [{ type: 'text', text: part.user }] });
    part.steps.forEach((step) => addStep(step, `toolu_${hex(`${key}:call:${entries.length}`, 24)}`));
    if (part.id) turnEnds.set(part.id, parentId!);
  }
  if (clock > now) throw new Error(`Session "${session.name}" in ${cwd} ends in the future; start it earlier`);

  const dir = path.join(sessionsDir, `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date(started).toISOString().replace(/[:.]/g, '-')}_${uuid}.jsonl`);
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry) + '\n').join(''));
  // The sidebar sorts by the time a file was last changed.
  fs.utimesSync(file, clock / 1000, clock / 1000);
  return { file, turnEnds };
}
