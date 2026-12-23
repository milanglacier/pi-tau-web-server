import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PROJECTS } from './scene/index.ts';
import { PROJECTS_DIR } from './scene.ts';
import { writeSession } from './session-file.ts';

const HELP = `Usage: npm run showcase -- [--port 3100] [--host 127.0.0.1]

Starts Tau on made-up projects and sessions, for screenshots and recordings.
Open the printed URL in a browser. Press Ctrl+C to stop and remove everything.

Options:
  --port   Server port (default: 3100)
  --host   Bind address (default: 127.0.0.1). Use 0.0.0.0 to open the page on
           a phone.

The showcase has its own home directory and Pi configuration, and it does not
pass on your API keys. Its replies are prepared, so it never contacts a model
provider and never reads or changes your own sessions.`;

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '3100' },
    host: { type: 'string', default: '127.0.0.1' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

// The page shows project paths, so the directory has a short name.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tau-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const code = path.join(home, 'code');
const agentDir = path.join(home, '.pi', 'agent');
const sessionsDir = path.join(agentDir, 'sessions');
fs.cpSync(PROJECTS_DIR, code, { recursive: true });
fs.cpSync(path.join(import.meta.dirname, 'agent'), agentDir, { recursive: true });
fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
  defaultProvider: 'anthropic', defaultModel: 'claude-opus-5-6', defaultThinkingLevel: 'high',
  // Keep little, so that compacting works even in the short sessions.
  compaction: { enabled: true, keepRecentTokens: 500 },
  enableInstallTelemetry: false,
}));

const open = PROJECTS.flatMap((project) => {
  const cwd = path.join(code, project.name);
  for (const session of project.saved) writeSession(session, cwd, sessionsDir);
  return project.open ? [{ ...project.open, ...writeSession(project.open, cwd, sessionsDir) }] : [];
});

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const piCli = path.join(path.dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))), 'bundle', 'cli.js');
const piCommand = path.join(home, '.pi', 'pi');
fs.writeFileSync(piCommand, `#!/bin/sh
exec ${quote(process.execPath)} ${quote(piCli)} --offline --no-extensions --extension ${quote(path.join(import.meta.dirname, 'pi-extension.ts'))} "$@"
`, { mode: 0o755 });

// Only these variables are passed on, so API keys and Tau settings are not.
const server = spawn(process.execPath, [
  path.join(import.meta.dirname, '..', 'bin', 'tau.js'),
  '--host', values.host, '--port', values.port, '--projects-dir', code, '--pi-command', piCommand,
], {
  cwd: code,
  env: {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, TZ: process.env.TZ,
    HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
server.on('exit', (exitCode) => process.exit(exitCode ?? 1));
// Ctrl+C reaches the server too. It closes its Pi processes and exits, and
// then this process exits and removes the directory.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => server.kill('SIGTERM'));

const url = await new Promise<string>((resolve) => {
  readline.createInterface({ input: server.stdout }).on('line', (line) => {
    const match = /Server running on (\S+)/.exec(line);
    if (match) resolve(match[1]);
  });
});

async function post(route: string, body: object) {
  const response = await fetch(new URL(route, url), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json() as { error?: string; success?: boolean; session: { id: string } };
  if (!response.ok || result.success === false) throw new Error(`${route}: ${result.error}`);
  return result;
}

try {
  // The browser opens the tab that was active last, so the tabs that start
  // working come after the others are ready.
  const tabs = [];
  for (const session of open) {
    const { session: { id } } = await post('/api/live-sessions/resume', { filePath: session.file });
    tabs.push({ id, session });
  }
  await delay(1500);
  for (const { id, session } of tabs) {
    if (session.goTo) await post('/api/rpc', { type: 'navigate_tree', sessionId: id, entryId: session.turnEnds.get(session.goTo) });
  }
  for (const { id, session } of tabs) {
    if (session.start) await post('/api/rpc', { type: 'prompt', sessionId: id, message: session.start.user });
  }
} catch (error) {
  console.error(error);
  server.kill('SIGTERM');
}

console.log(`
The showcase is running at ${url}

Prompts with a prepared reply, for recordings:
${PROJECTS.filter(({ live }) => live.length).map(({ name, live }) => `  ${name}\n${live.map(({ user }) => `    ${user}`).join('\n')}`).join('\n')}

Press Ctrl+C to stop.`);
