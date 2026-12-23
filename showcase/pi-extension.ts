import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ExtensionAPI, ProviderConfig } from '@earendil-works/pi-coding-agent';

import { PROJECTS } from './scene/index.ts';
import type { LiveTurn, Step } from './scene.ts';

// Plays the prepared replies of the showcase inside the real Pi. Pi runs its
// own agent loop and its own read, edit and write tools. This extension
// replaces the model and the output of bash commands, so nothing contacts a
// provider and no command runs.

type StreamSimple = NonNullable<ProviderConfig['streamSimple']>;
type Stream = ReturnType<StreamSimple>;
type AssistantMessage = Awaited<ReturnType<Stream['result']>>;
type Messages = Parameters<StreamSimple>[1]['messages'];

const PROVIDERS = {
  anthropic: 'anthropic-messages',
  openai: 'openai-responses',
  google: 'google-generative-ai',
  openrouter: 'openai-completions',
} as const;

/** Commands that ask for permission first. */
const NEEDS_PERMISSION = /^(terraform apply|git push|kubectl (apply|delete))\b/;
const POLICY = 'Matched rule: commands that change shared infrastructure → ask';

const project = PROJECTS.find(({ name }) => name === path.basename(process.cwd()));
const turns: LiveTurn[] = [...(project?.open?.start ? [project.open.start] : []), ...(project?.live || [])];

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function textOf(message: Messages[number]) {
  const { content } = message as { content: string | Array<{ type: string; text?: string }> };
  return typeof content === 'string' ? content : content.map((block) => block.text || '').join('');
}

function unpreparedReply(): Step {
  const prompts = project?.live.map(({ user }) => `- ${user}`) || [];
  return {
    text: prompts.length
      ? `This is the Tau showcase, so only a few prompts have a reply. In this project you can send:\n\n${prompts.join('\n')}`
      : 'This is the Tau showcase, so only a few prompts have a reply, and none of them belong to this project.',
  };
}

/** The next step of the reply to the last prompt. */
function nextStep(messages: Messages): Step {
  const promptIndex = messages.map(({ role }) => role).lastIndexOf('user');
  const prompt = promptIndex < 0 ? '' : normalize(textOf(messages[promptIndex]));
  const turn = turns.find(({ user }) => normalize(user) === prompt);
  if (!turn) return unpreparedReply();
  const last = messages.at(-1);
  if (turn.refused && last?.role === 'toolResult' && last.isError) return { text: turn.refused };
  const done = messages.slice(promptIndex).filter(({ role }) => role === 'assistant').length;
  return turn.steps[done] || { text: 'Done.' };
}

function summaryOf(messages: Messages) {
  const request = textOf(messages.at(-1)!);
  const goal = /\[User\]: ([^\n]+)/.exec(request)?.[1] || 'Continue the work in this project.';
  return [
    '## Goal', goal,
    '## Progress', '- The cause was found and the change is in place.\n- The tests pass.',
    '## Next steps', '1. Review the diff once more.\n2. Commit the change.',
  ].join('\n\n');
}

export default async function showcase(pi: ExtensionAPI): Promise<void> {
  const aiModule: string = '@earendil-works/pi-ai';
  const { createAssistantMessageEventStream } = await import(aiModule) as { createAssistantMessageEventStream: () => Stream };
  const { createBashToolDefinition } = await import('@earendil-works/pi-coding-agent');

  let compacted = false;
  pi.on('session_compact', () => { compacted = true; });

  const streamSimple: StreamSimple = (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const signal = options?.signal;
    const output: AssistantMessage = {
      role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'pending', timestamp: Date.now(),
    };

    /** Sends the text a few characters at a time, as a provider does. */
    const type = async (text: string, send: (delta: string) => void) => {
      for (const piece of text.match(/[\s\S]{1,9}/g) || []) {
        await delay(22, undefined, { signal });
        send(piece);
      }
    };

    const setUsage = () => {
      const { usage } = output;
      const previous = compacted ? undefined : context.messages.filter((message) => message.role === 'assistant').at(-1);
      usage.cacheRead = previous?.usage.totalTokens || Math.ceil(JSON.stringify(context.messages).length / 4);
      usage.input = 350;
      usage.output = Math.ceil(JSON.stringify(output.content).length / 4);
      usage.totalTokens = usage.input + usage.output + usage.cacheRead;
      usage.cost.input = usage.input * model.cost.input / 1e6;
      usage.cost.output = usage.output * model.cost.output / 1e6;
      usage.cost.cacheRead = usage.cacheRead * model.cost.cacheRead / 1e6;
      usage.cost.total = usage.cost.input + usage.cost.output + usage.cost.cacheRead;
      compacted = false;
    };

    void (async () => {
      await delay(700, undefined, { signal });
      stream.push({ type: 'start', partial: output });
      const isSummary = context.messages.some((message) => message.role === 'system' && JSON.stringify(message).includes('context summarization assistant'));
      const step = isSummary ? { text: summaryOf(context.messages) } : nextStep(context.messages);

      if (step.thinking && options?.reasoning) {
        const block = { type: 'thinking' as const, thinking: '' };
        const contentIndex = output.content.push(block) - 1;
        stream.push({ type: 'thinking_start', contentIndex, partial: output });
        await type(step.thinking, (delta) => {
          block.thinking += delta;
          stream.push({ type: 'thinking_delta', contentIndex, delta, partial: output });
        });
        stream.push({ type: 'thinking_end', contentIndex, content: block.thinking, partial: output });
      }
      if (step.text) {
        const block = { type: 'text' as const, text: '' };
        const contentIndex = output.content.push(block) - 1;
        stream.push({ type: 'text_start', contentIndex, partial: output });
        await type(step.text, (delta) => {
          block.text += delta;
          stream.push({ type: 'text_delta', contentIndex, delta, partial: output });
        });
        stream.push({ type: 'text_end', contentIndex, content: block.text, partial: output });
      }
      if (step.tool) {
        const toolCall = { type: 'toolCall' as const, id: `toolu_${Date.now().toString(36)}`, name: step.tool.name, arguments: step.tool.args };
        const contentIndex = output.content.push(toolCall) - 1;
        stream.push({ type: 'toolcall_start', contentIndex, partial: output });
        await delay(400, undefined, { signal });
        stream.push({ type: 'toolcall_delta', contentIndex, delta: JSON.stringify(step.tool.args), partial: output });
        stream.push({ type: 'toolcall_end', contentIndex, toolCall, partial: output });
      }
      if (!isSummary) setUsage();
      const reason = step.tool ? 'toolUse' : 'stop';
      output.stopReason = reason;
      stream.push({ type: 'done', reason, message: output });
      stream.end();
    })().catch((error: unknown) => {
      const reason = signal?.aborted ? 'aborted' : 'error';
      output.stopReason = reason;
      output.errorMessage = error instanceof Error ? error.message : String(error);
      stream.push({ type: 'error', reason, error: output });
      stream.end();
    });
    return stream;
  };

  // Without a model list, each provider keeps Pi's own models and prices.
  for (const [provider, api] of Object.entries(PROVIDERS)) {
    pi.registerProvider(provider, { api, baseUrl: 'http://127.0.0.1:1/never-used', apiKey: 'showcase', streamSimple });
  }

  pi.registerTool(createBashToolDefinition(process.cwd(), {
    operations: {
      exec: async (command, _cwd, { onData, signal }) => {
        const tool = turns.flatMap(({ steps }) => steps).find((step) => step.tool?.args.command === command)?.tool;
        if (!tool) return { exitCode: 0 };
        for (const line of tool.output.split('\n')) {
          await delay(tool.lineDelay ?? 120, undefined, { signal });
          onData(Buffer.from(`${line}\n`));
        }
        // A plain timer would let the command finish. Only the Stop button or
        // closing the tab ends it.
        while (tool.keepsRunning) await delay(60_000, undefined, { signal });
        return { exitCode: tool.failed ? 1 : 0 };
      },
    },
  }));

  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName !== 'bash') return;
    const command = String(event.input.command);
    if (!NEEDS_PERMISSION.test(command)) return;
    const approved = await ctx.ui.confirm('Permission Required', `Allow bash command '${command}'?\n${POLICY}`, { signal: ctx.signal });
    if (!approved) return { block: true, reason: `User denied bash command '${command}'.\n${POLICY}` };
  });
}
