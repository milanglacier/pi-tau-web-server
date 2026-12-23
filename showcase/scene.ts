import fs from 'node:fs';
import path from 'node:path';

// The parts a made-up project is built from. The same steps describe a saved
// session, which start.ts writes to a file, and a live reply, which
// pi-extension.ts plays when a prompt arrives.

export const PROJECTS_DIR = path.join(import.meta.dirname, 'projects');

/** What the agent says around a tool call. */
export type Say = { thinking?: string; text?: string };

export type ToolUse = {
  name: 'bash' | 'read' | 'edit' | 'write';
  args: Record<string, string | Array<Record<string, string>>>;
  /** The result in a saved session. A live reply uses it only for bash, because Pi runs the other tools for real. */
  output: string;
  /** The command exits with an error. */
  failed?: boolean;
  /** Milliseconds between the lines of a live bash command. */
  lineDelay?: number;
  /** A live bash command that prints its output and then runs until it is stopped. */
  keepsRunning?: boolean;
};

/** One assistant message, with at most one tool call. */
export type Step = Say & { tool?: ToolUse };

export type Turn = { user: string; steps: Step[] };

export type LiveTurn = Turn & {
  /** The reply when the user refuses the permission request of the last command. */
  refused?: string;
};

export type Compaction = { summary: string; tokensBefore: number; tokensAfter: number };

/** Goes back to the message with `id` of an earlier turn and continues from there. */
export type SessionPart =
  | (Turn & { id?: string; after?: string })
  | { compaction: Compaction };

export type SavedSession = {
  /** The name in the sidebar. Without one, the sidebar shows the first message. */
  name?: string;
  model: string;
  thinking: string;
  /** Days before today, and the local time of the first message. */
  daysAgo: number;
  time: string;
  /** Tokens in the context after the last reply. */
  context: number;
  parts: SessionPart[];
};

/** A session that is open in a tab when the showcase starts. */
export type OpenSession = Omit<SavedSession, 'daysAgo' | 'time'> & {
  minutesAgo: number;
  /** The tree position to move to, as the `id` of a turn. */
  goTo?: string;
  /** A prompt sent when the showcase starts. */
  start?: LiveTurn;
};

export type Project = {
  name: string;
  open?: OpenSession;
  saved: SavedSession[];
  /** Prompts with a prepared reply, for recordings. */
  live: LiveTurn[];
};

export function bash(command: string, output: string, more: Say & Pick<ToolUse, 'failed' | 'lineDelay' | 'keepsRunning'> = {}): Step {
  const { failed, lineDelay, keepsRunning, ...say } = more;
  return { ...say, tool: { name: 'bash', args: { command }, output: output.trim(), failed, lineDelay, keepsRunning } };
}

/** Steps on the files of one project. Reads show the files under showcase/projects. */
export function filesOf(project: string) {
  return {
    read: (file: string, more: Say = {}): Step => ({
      ...more,
      tool: { name: 'read', args: { path: file }, output: fs.readFileSync(path.join(PROJECTS_DIR, project, file), 'utf8') },
    }),
  };
}

/** A read of a file that a later step of the session changes, with its text at that moment. */
export function readText(file: string, text: string, more: Say = {}): Step {
  return { ...more, tool: { name: 'read', args: { path: file }, output: text } };
}

export function edit(file: string, oldText: string, newText: string, more: Say = {}): Step {
  return {
    ...more,
    tool: { name: 'edit', args: { path: file, edits: [{ oldText, newText }] }, output: `Successfully replaced 1 block(s) in ${file}.` },
  };
}

export function write(file: string, content: string, more: Say = {}): Step {
  return {
    ...more,
    tool: { name: 'write', args: { path: file, content }, output: `Successfully wrote ${content.length} bytes to ${file}` },
  };
}

export function say(text: string, thinking?: string): Step {
  return { text: text.trim(), thinking };
}
