/**
 * Main App - Ties everything together
 */

import { WebSocketClient } from './websocket-client.js';
import { StateManager } from './state.js';
import { MessageRenderer } from './message-renderer.js';
import { ToolCardRenderer, type ToolCardState, type ToolExecution, type ToolResult } from './tool-card.js';
import { BottomFollower } from './bottom-follow.js';
import { findPositionElement, holdPosition, keepPositionsOf, loadPosition, readPosition, savePosition, type ReadingPosition } from './reading-position.js';
import { attachCompletionList } from './completion-list.js';
import { modelMeta, modelRef, normalizeModelList, searchModels } from './model-match.js';
import { DialogHandler, type DialogRequest } from './dialogs.js';
import { SessionSidebar, type SidebarProject, type SidebarSession } from './session-sidebar.js';
import { themes, applyTheme, getCurrentTheme } from './themes.js';
import { setupLauncherPanel } from './launcher-panel.js';
import { setupModelPicker } from './model-picker.js';
import { setupTreeView } from './tree-view.js';
import { setupVoiceInput } from './voice-input.js';
import { setupCommandPalette } from './command-palette.js';
import { setupSessionStatsCard, type SessionStats } from './session-stats-card.js';
import { isImeComposition } from './keyboard.js';
import { buildHistoryItems, type HistoryItem, type SessionHistoryEntry } from './history-render.js';
import { blockedCommandNote, isTauHandledName, parseCompactCommand, resolveSlashCommand, slashCommandName } from './slash-commands.js';
import { setupComposerCompletion } from './composer-completion.js';
import { formatElapsed, renderCompactionRow, type CompactionRowState, type SummaryRetry } from './compaction-row.js';

import type { AppEvent, AppMessage, ExtensionUIRequest, InteractionState, LiveSession, MessageContentBlock, ModelRecord, PendingDialog, PendingImage, QueuedCommand, RpcCommand, UsageRecord } from './app-types.js';

type LiveSessionSnapshotData = {
  sessionId?: string;
  sessionFile?: string | null;
  session?: LiveSession;
  isStreaming?: boolean;
  streamingReply?: { thinking: string; text: string } | null;
  eventSeq?: number;
  model?: ModelRecord | null;
  thinkingLevel?: string;
  entries?: SessionHistoryEntry[];
  /** Where `entries` begins in the session's history, when only its newest part was sent. */
  entriesStart?: number;
  historyEpoch?: number;
  pendingDialogs?: PendingDialog[];
  interactionRevision?: number;
  compaction?: LiveSession['compaction'];
};

type CompactionResult = { summary?: string; tokensBefore?: number; estimatedTokensAfter?: number };
type RunningCompaction = Extract<CompactionRowState, { status: 'running' }>;

type RpcEventDetail = { sessionId?: string; event?: AppEvent };

// Initialize components
const wsUrl = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
const wsClient = new WebSocketClient(wsUrl);
const state = new StateManager();
// All element lookups below query the app's static index.html shell, which is
// present before this module runs (the script is a deferred module at the end
// of <body>). A missing element means the page is structurally broken, so we
// assert non-null at the query site rather than guarding every usage.
const bottomFollower = new BottomFollower(document.getElementById('messages')!);
const messageRenderer = new MessageRenderer(document.getElementById('messages')!, bottomFollower);
const toolCardRenderer = new ToolCardRenderer(document.getElementById('messages')!, bottomFollower);
const dialogHandler = new DialogHandler(document.getElementById('dialog-container')!, {
  async send(command) {
    const response = await fetch('/api/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || 'Could not send response. Please retry.');
  },
}, () => activeLiveSessionId);

// Session sidebar
const sidebar = new SessionSidebar(
  document.getElementById('session-list')!,
  handleSessionSelect,
  (project) => openNewLiveSessionModal(project.path)
);

// UI elements
const messageInput = document.getElementById('message-input') as HTMLTextAreaElement;
const chatForm = document.getElementById('chat-form')!;
const sendBtn = document.getElementById('send-btn')!;
const abortBtn = document.getElementById('abort-btn')!;
const statusIndicator = document.getElementById('status-indicator')!;
const statusText = document.getElementById('status-text')!;
// Tracks the pending timer that restores statusText after a transient
// status message (rpcCommand success/error). Any new status message must
// clear this so a stale restore cannot overwrite a later, longer-lived
// message (e.g. the red-dot error flash).
let statusRestoreTimer: ReturnType<typeof setTimeout> | null = null;
// Tracks the pending timer that restores the status indicator (dot) and
// text after a red-dot error flash. Kept SEPARATE from statusRestoreTimer
// so a normal setStatusMessage call cannot cancel the only callback that
// would clear the `error` class — otherwise an unrelated status update
// during the 3s flash would strand the dot red with no timer to reset it.
let statusFlashTimer: ReturnType<typeof setTimeout> | null = null;
// Restore the status indicator dot to its real connection/streaming state.
// Only touches the indicator class (not statusText), so callers can set the
// accompanying text themselves.
function restoreStatusIndicator() {
  const open = wsClient.ws?.readyState === WebSocket.OPEN;
  statusIndicator.className = `status-indicator ${
    open && state.isStreaming ? 'streaming' : (open ? 'connected' : 'disconnected')
  }`;
}
// Set a transient statusText message and schedule its restore. Cancels any
// previously scheduled restore so overlapping messages cannot race. A new
// status message also supersedes any active error flash: it cancels the
// flash's restore and returns the dot to its real state so the `error`
// class cannot linger with no timer to clear it.
function setStatusMessage(text: string, restoreText: string | null = null, restoreMs = 3000) {
  if (statusFlashTimer !== null) {
    clearTimeout(statusFlashTimer);
    statusFlashTimer = null;
    restoreStatusIndicator();
  }
  clearTimeout(statusRestoreTimer ?? undefined);
  statusText.textContent = text;
  if (restoreText !== null) {
    statusRestoreTimer = setTimeout(() => {
      statusRestoreTimer = null;
      statusText.textContent = currentStatusText();
    }, restoreMs);
  }
}
// Turn the status indicator red and show an error message; after `ms`,
// restore the indicator to the real connection state and reset the text.
function flashStatusError(msg: string, ms = 3000) {
  // Reset the class atomically so no stale connected/disconnected/streaming
  // class lingers alongside `error` (matches updateConnectionStatus' style).
  statusIndicator.className = 'status-indicator error';
  // Cancel any pending status-text restore (e.g. rpcCommand's 'Done' ->
  // 'Connected' timer from an earlier successful step in the same flow) so it
  // cannot overwrite this error message while the red dot persists.
  clearTimeout(statusRestoreTimer ?? undefined);
  // Cancel any prior flash restore so overlapping flashes (a second
  // model-save failure within 3s) cannot leak a stray restore that
  // would reset the dot before this flash's own restore fires.
  clearTimeout(statusFlashTimer ?? undefined);
  statusText.textContent = msg;
  // Schedule the dot+text restore on the dedicated statusFlashTimer so a
  // later setStatusMessage (e.g. the user clicking the thinking-level cycle
  // button right after a thinking-level failure) cannot cancel the only
  // callback that clears the `error` class. If a new status message does
  // arrive, setStatusMessage itself retires the flash via restoreStatusIndicator.
  statusFlashTimer = setTimeout(() => {
    statusFlashTimer = null;
    restoreStatusIndicator();
    statusText.textContent = currentStatusText();
  }, ms);
}

const sidebarEl = document.getElementById('sidebar')!;
const sidebarToggle = document.getElementById('sidebar-toggle')!;
const sidebarOverlay = document.getElementById('sidebar-overlay')!;

const refreshSessionsBtn = document.getElementById('refresh-sessions-btn')!;
const sessionSearchInput = document.getElementById('session-search-input')!;
const typingIndicator = document.getElementById('typing-indicator')!;

const contextPillEl = document.getElementById('context-pill')!;
const scrollBottomBtn = document.getElementById('scroll-bottom-btn')!;
const scrollBottomBadge = document.getElementById('scroll-bottom-badge')!;
const messagesContainer = document.getElementById('messages')!;
const launcherPanel = setupLauncherPanel({
  launcherEl: document.getElementById('launcher')!,
  messagesContainer,
  async createSession(projectPath) {
    try {
      const res = await fetch('/api/live-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: projectPath, model: '' }),
      });
      const data = await res.json();
      if (data.session) {
        upsertLiveSession(data.session);
        await selectLiveSession(data.session.id);
      }
    } catch (e) {
      console.error('[Launcher] Failed to create Tau tab:', e);
    }
  },
});

// State tracking
let currentStreamingElement: HTMLElement | null = null;
let currentStreamingText = '';
let currentStreamingThinking = '';
let currentEventSeq = 0;
// Events arriving for the active tab while its snapshot downloads. Any event
// newer than the snapshot is replayed once the snapshot is applied.
let loadingSnapshot: { sessionId: string; events: AppEvent[] } | null = null;
// Queued messages wait until the conversation and its current status are restored.
let applyingMissedEvents = false;
// A failed assistant reply is kept here until the whole turn settles. Pi may
// still retry it, and an error the user never saw as final should not appear.
type PendingAssistantError = { element: HTMLElement | null; errorMessage: string };
let pendingAssistantError: PendingAssistantError | null = null;
let retryStatusElement: HTMLElement | null = null;
let sessionTotalCost = 0;
// True once Pi's own session stats set sessionTotalCost. Costs found in older
// history loaded after that are already part of it.
let costFromStats = false;
let lastInputTokens = 0;
// True while lastInputTokens is Pi's estimate after a compaction. The next
// reply that reports usage replaces it with a real count.
let contextTokensEstimated = false;
// The transcript row of the compaction running in the viewed tab.
type CompactionRowRef = { element: HTMLElement; state: RunningCompaction };
let compactionRow: CompactionRowRef | null = null;
let compactionElapsedTimer: ReturnType<typeof setInterval> | null = null;
let contextWindowSize = 0;  // fetched from model info
let originalTitle = document.title;
let hasFocus = true;
let unreadCount = 0;
let hasNewWhileScrolled = false;
let lastSentMessage: string | null = null; // Track to avoid duplicate rendering from backend echo events
let lastUsage: UsageRecord | null = null; // Full usage object for context visualiser
let activeLiveSessionFile: string | null = null; // The active live session file path
let viewingActiveSession = false; // Whether we're viewing a live backend Tau tab or historical read-only session
let hasReceivedInitialServerState = false;
let liveSessions: LiveSession[] = [];
let activeLiveSessionId = localStorage.getItem('tau-active-live-session-id') || null;
let hasRestoredInitialLiveSession = false;
let pendingExtensionUIRequests: ExtensionUIRequest[] = []; // background notifications only
const interactionStates = new Map<string, InteractionState>();
const operationRevisions = new Map<string, number>();
const sessionStateRevisions = new Map<string, number>();
const abortRequests = new Map<string, Promise<void>>();
const localAbortStates = new Map<string, NonNullable<LiveSession['abortState']>>();
const settledWhileStopping = new Set<string>();
type QueuedDispatch = {
  id: string;
  command: QueuedCommand;
  started: boolean;
  accepted: boolean;
  uncertain?: boolean;
  reconcileAfterReconnect?: boolean;
  reconciling?: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
};
const queuedPrompts = new Map<string, QueuedDispatch>();
// Tabs that asked Pi to compact and have not seen it start yet. They count as
// compacting, so a message sent in that gap is queued instead of rejected.
const compactRequests = new Set<string>();
// Counts compaction_start events per tab, so a compact request can tell
// whether Pi began compacting before it failed.
const compactionStarts = new Map<string, number>();
// WebSocket prompts by command id, so a rejection can be shown in its tab.
const sentPrompts = new Map<string, string>();
dialogHandler.onIdle = () => processQueuedExtensionUIRequest();

// ═══════════════════════════════════════
// Focus tracking for tab title notifications
// ═══════════════════════════════════════

window.addEventListener('focus', () => {
  hasFocus = true;
  unreadCount = 0;
  document.title = originalTitle;
});





window.addEventListener('blur', () => {
  hasFocus = false;
});

// Reconnect WebSocket when returning to the app (iOS suspends WS connections)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wsClient.ws?.readyState !== WebSocket.OPEN) {
    console.log('[App] Returning to app, reconnecting...');
    wsClient.forceReconnect();
  }
});

// ═══════════════════════════════════════
// Scroll-to-bottom button + new message indicator
// ═══════════════════════════════════════

bottomFollower.onChange((following) => {
  if (following) {
    scrollBottomBtn.classList.add('hidden');
    scrollBottomBadge.classList.add('hidden');
    hasNewWhileScrolled = false;
  } else {
    scrollBottomBtn.classList.remove('hidden');
  }
});

scrollBottomBtn.addEventListener('click', scrollToBottom);

function scrollToBottom() {
  bottomFollower.setFollowing(true);
  messagesContainer.scrollTo({ top: messagesContainer.scrollHeight, behavior: 'smooth' });
}

function showNewMessageBadge() {
  if (!bottomFollower.following) {
    hasNewWhileScrolled = true;
    scrollBottomBadge.classList.remove('hidden');
  }
}

// ═══════════════════════════════════════
// WebSocket event handlers
// ═══════════════════════════════════════

wsClient.addEventListener('connected', () => {
  updateConnectionStatus('connected');
  // Fetch model context window size for token % display
  setTimeout(fetchContextWindow, 1000);
  // A dispatch that settled while the socket was down never saw its
  // agent_settled. Ask Pi for fresh state so the lock cannot outlive the
  // operation it guarded; a still-running operation keeps it locked.
  for (const [sessionId, queued] of queuedPrompts) void reconcileAcceptedPrompt(sessionId, queued, true);
});

wsClient.addEventListener('disconnected', () => {
  updateConnectionStatus('disconnected');
  // Any conversation may miss messages until the connection returns.
  // The shown conversation needs a fresh snapshot before it can be saved.
  parkedViews.clear();
  loadingSnapshot = null;
  activeViewReady = false;
});

wsClient.addEventListener('reconnectFailed', () => {
  updateConnectionStatus('disconnected');
  messageRenderer.renderError('Connection lost. Please refresh the page.');
});

wsClient.addEventListener('rpcEvent', (e: Event) => {
  const detail = (e as CustomEvent<RpcEventDetail>).detail || {};
  const event = (detail.event || detail) as AppEvent;
  const sessionId = detail.sessionId;
  if (sessionId) {
    sessionStateRevisions.set(sessionId, (sessionStateRevisions.get(sessionId) || 0) + 1);
    const session = liveSessions.find(s => s.id === sessionId);
    if (event.type === 'agent_start') {
      operationRevisions.set(sessionId, (operationRevisions.get(sessionId) || 0) + 1);
      const queued = queuedPrompts.get(sessionId);
      if (queued) {
        queued.started = true;
        if (queued.uncertain) void reconcileAcceptedPrompt(sessionId, queued);
      }
    }
    if (event.type === 'agent_settled') {
      queuedPrompts.delete(sessionId);
      renderQueuedMessages();
      if (abortState(sessionId) === 'stopping') settledWhileStopping.add(sessionId);
      localAbortStates.delete(sessionId);
    }
    if (event.type === 'compaction_start') {
      compactRequests.delete(sessionId);
      compactionStarts.set(sessionId, (compactionStarts.get(sessionId) || 0) + 1);
    }
    if (session) {
      session.lastActiveAt = new Date().toISOString();
      if (event.type === 'agent_start' || event.type === 'turn_start') session.isStreaming = true;
      if (event.type === 'agent_settled') session.isStreaming = false;
      if (event.type === 'compaction_start') {
        session.compaction = { reason: String(event.reason || 'manual'), startedAt: Date.now() };
        if (event.reason === 'threshold' || event.reason === 'overflow') session.isStreaming = true;
      }
      if (event.type === 'compaction_end') session.compaction = null;
      if (event.type === 'agent_start' || event.type === 'turn_start' || event.type === 'agent_settled') {
        // Keep an open tree modal honest: disable its rows while the turn
        // runs, and refetch the tree (re-enabling the rows) when it ends.
        treeViewController.notifyStreamingChanged(sessionId, !!session.isStreaming);
      }
      if (event.type === 'session_name' && event.name) session.sessionName = event.name;
      if ((event.message as AppMessage)?.role === 'assistant' && (event.message as AppMessage)?.usage) {
        session.contextUsage = { ...(session.contextUsage || {}), usage: (event.message as AppMessage).usage };
      }
      renderLiveTabs();
    }
    if (sessionId !== activeLiveSessionId || !viewingActiveSession) {
      if (event.type === 'extension_ui_request') queueExtensionUIRequest(event, sessionId);
      bufferParkedEvent(sessionId, event);
      return;
    }
    if (loadingSnapshot && loadingSnapshot.sessionId === sessionId) {
      if (event.type === 'extension_ui_request') handleExtensionUIRequest(event, sessionId);
      else loadingSnapshot.events.push(event);
      if (session && (event.type === 'agent_start' || event.type === 'turn_start' || event.type === 'agent_settled' || event.type === 'compaction_start')) {
        state.setStreaming(!!session.isStreaming);
        showTypingIndicator(!!session.isStreaming);
        updateUI();
      }
      return;
    }
  }
  handleRPCEvent(event, sessionId);
});

// Replies to prompts sent over the WebSocket. A rejected message must never
// look sent without a word, for example when Pi is busy compacting.
wsClient.addEventListener('rpcResponse', (e: Event) => {
  const response = (e as CustomEvent<{ id?: string; command?: string; success?: boolean; error?: string; delivery?: string }>).detail || {};
  if (response.command !== 'prompt') return;
  const sessionId = response.id ? sentPrompts.get(response.id) : undefined;
  if (response.id) sentPrompts.delete(response.id);
  if (response.success !== false) return;
  const reason = response.error || 'Pi did not accept the message';
  const text = response.delivery === 'uncertain'
    ? `The message may not have been sent: ${reason}`
    : `The message was not sent: ${reason}`;
  if (!sessionId || (viewingActiveSession && sessionId === activeLiveSessionId)) messageRenderer.renderError(text);
  else flashStatusError(text, 5000);
});

wsClient.addEventListener('serverError', (e: Event) => {
  messageRenderer.renderError((e as CustomEvent<{ message: string }>).detail.message);
});

wsClient.addEventListener('stateUpdate', (e: Event) => {
  const detail = (e as CustomEvent<{ liveSessions?: LiveSession[] }>).detail;
  const wasViewingLive = viewingActiveSession;
  const launcherVisible = launcherPanel.isVisible();
  hasReceivedInitialServerState = true;
  setLiveSessions(detail.liveSessions || []);
  keepPositionsOf(liveSessions.map(session => session.id));
  if (!hasRestoredInitialLiveSession || (wasViewingLive && !launcherVisible)) {
    hasRestoredInitialLiveSession = true;
    restoreActiveLiveSession();
  } else {
    if (activeLiveSessionId && !liveSessions.some(s => s.id === activeLiveSessionId)) {
      activeLiveSessionId = null;
      activeLiveSessionFile = null;
      sidebar.clearActive();
      localStorage.removeItem('tau-active-live-session-id');
      renderQueuedMessages();
      renderLiveTabs();
    }
    updateLiveSessionInputState();
    syncSidebarOpenSessions();
  }
});

wsClient.addEventListener('liveSessionCreated', (e: Event) => {
  upsertLiveSession((e as CustomEvent<LiveSession>).detail);
});

wsClient.addEventListener('liveSessionUpdated', (e: Event) => {
  const detail = (e as CustomEvent<LiveSession>).detail;
  const previousAbortState = liveSessions.find(session => session.id === detail.id)?.abortState;
  upsertLiveSession(detail);
  // Native Abort acknowledgement can establish idle without agent_settled.
  // Never let an acknowledgement for an older operation stop a newer one:
  // the server's isStreaming metadata already accounts for that race.
  const acknowledgedStop = previousAbortState && previousAbortState !== 'idle' && detail.abortState === 'idle';
  if (acknowledgedStop) {
    localAbortStates.delete(detail.id);
    settledWhileStopping.delete(detail.id);
    if (detail.id === activeLiveSessionId && viewingActiveSession && detail.isStreaming === false) {
      state.setStreaming(false);
      toolCardRenderer.settleNestedCalls();
      showTypingIndicator(false);
    }
  }
  if (detail?.id === activeLiveSessionId) {
    applyActiveSessionMetadata(detail);
    updateUI();
  }
});

wsClient.addEventListener('liveSessionClosed', (e: Event) => {
  handleLiveSessionClosed((e as CustomEvent<{ sessionId: string }>).detail.sessionId);
});

wsClient.addEventListener('interactionState', (e: Event) => {
  reconcileInteractionState((e as CustomEvent<InteractionState>).detail);
});

// Receive a full live-session state snapshot.
wsClient.addEventListener('liveSessionSnapshot', (e: Event) => {
  const detail = (e as CustomEvent<LiveSessionSnapshotData>).detail;
  // New entries replace the history a kept view was built from, for example
  // after a session tree navigation.
  if (detail.sessionId && detail.entries) parkedViews.delete(detail.sessionId);
  if (!detail.sessionId || detail.sessionId === activeLiveSessionId) {
    liveSessionLoadToken++;
    loadingSnapshot = null;
  }
  applyLiveSessionSnapshot(detail);
});

// ═══════════════════════════════════════
// Live-session tabs
// ═══════════════════════════════════════

const liveTabsList = document.getElementById('live-tabs-list');
const liveTabAddBtn = document.getElementById('live-tab-add');
const newLiveSessionOverlay = document.getElementById('new-live-session-overlay');
const newLiveSessionModal = document.getElementById('new-live-session-modal');
const newLiveSessionForm = document.getElementById('new-live-session-form');
const newLiveSessionCwd = document.getElementById('new-live-session-cwd') as HTMLInputElement;
const newLiveSessionModel = document.getElementById('new-live-session-model') as HTMLInputElement;
const newLiveSessionProjects = document.getElementById('new-live-session-projects');
const newLiveSessionSubmit = document.getElementById('new-live-session-submit')!;

function setLiveSessions(sessions: LiveSession[]) {
  liveSessions = sessions || [];
  renderLiveTabs();
  syncSidebarOpenSessions();
}

function handleLiveSessionClosed(closedId: string) {
  if (!closedId) return;
  savePosition(closedId, null);
  liveSessions = liveSessions.filter(s => s.id !== closedId);
  messageQueue = messageQueue.filter(cmd => cmd.sessionId !== closedId);
  pendingExtensionUIRequests = pendingExtensionUIRequests.filter(req => req.sessionId !== closedId);
  interactionStates.delete(closedId);
  operationRevisions.delete(closedId);
  sessionStateRevisions.delete(closedId);
  localAbortStates.delete(closedId);
  settledWhileStopping.delete(closedId);
  queuedPrompts.delete(closedId);
  compactRequests.delete(closedId);
  compactionStarts.delete(closedId);
  parkedViews.delete(closedId);
  if (dialogHandler.currentRequest?.sessionId === closedId) {
    dialogHandler.clearCurrentDialog();
    processQueuedExtensionUIRequest();
  }
  renderQueuedMessages();
  if (activeLiveSessionId === closedId) {
    const wasViewingActive = viewingActiveSession;
    activeLiveSessionId = null;
    localStorage.removeItem('tau-active-live-session-id');
    activeLiveSessionFile = null;
    sidebar.clearActive();
    currentStreamingElement = null;
    currentStreamingThinking = '';
    currentStreamingText = '';
    currentEventSeq = 0;
    if (loadingSnapshot?.sessionId === closedId) loadingSnapshot = null;
    pendingAssistantError = null;
    retryStatusElement = null;
    state.reset();
    showTypingIndicator(false);
    if (wasViewingActive) {
      clearConversation();
      const next = getMostRecentLiveSession();
      if (next) selectLiveSession(next.id);
      else {
        viewingActiveSession = false;
        messageRenderer.renderWelcome();
        updateLiveSessionInputState();
        updateUI();
      }
    } else {
      updateLiveSessionInputState();
      updateUI();
    }
  }
  renderLiveTabs();
  syncSidebarOpenSessions();
}

function upsertLiveSession(session: LiveSession) {
  if (!session) return;
  sessionStateRevisions.set(session.id, (sessionStateRevisions.get(session.id) || 0) + 1);
  const idx = liveSessions.findIndex(s => s.id === session.id);
  let shouldRenderTabs = false;
  if (idx >= 0) {
    const before = liveTabSignature(liveSessions[idx]);
    liveSessions[idx] = { ...liveSessions[idx], ...session };
    shouldRenderTabs = before !== liveTabSignature(liveSessions[idx]);
  } else {
    liveSessions.push(session);
    shouldRenderTabs = true;
  }
  if (shouldRenderTabs) renderLiveTabs();
  syncSidebarOpenSessions();
}

function getMostRecentLiveSession() {
  return [...liveSessions].sort((a, b) =>
    new Date(b.lastActiveAt || b.createdAt || 0).getTime() - new Date(a.lastActiveAt || a.createdAt || 0).getTime()
  )[0] || null;
}

function basename(p: string) {
  return (p || '').split(/[/\\]/).filter(Boolean).pop() || p || 'session';
}

function compactModelLabel(session: LiveSession) {
  const raw = session.modelLabel || session.modelSpec || (session.model as ModelRecord)?.id || (session.model as ModelRecord)?.name || 'default';
  return String(raw).replace(/^.*\//, '').replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

function liveTabSignature(session: LiveSession) {
  return [
    session.sessionName || basename(session.cwd || ''),
    compactModelLabel(session),
    session.cwd || '',
    session.modelSpec || '',
    sessionIsBusy(session) ? 'streaming' : 'idle',
    pendingInteractionCount(session.id),
  ].join('\u001f');
}

/** Whether the tab shows activity: a reply or a compaction is running. */
function sessionIsBusy(session: LiveSession) {
  return !!session.isStreaming || !!session.compaction || compactRequests.has(session.id);
}

function renderLiveTabs() {
  if (!liveTabsList) return;
  const existing = new Map<string, HTMLButtonElement>();
  liveTabsList.querySelectorAll<HTMLButtonElement>('.live-tab').forEach((tab) => {
    if (tab.dataset.sessionId) existing.set(tab.dataset.sessionId, tab);
  });
  const seen = new Set<string>();
  liveSessions.forEach((session, index) => {
    let tab = existing.get(session.id);
    if (!tab) {
      tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'live-tab';
      tab.dataset.sessionId = session.id;
      tab.addEventListener('click', () => selectLiveSession(session.id));
    }
    seen.add(session.id);
    tab.classList.toggle('active', session.id === activeLiveSessionId);
    tab.title = `${session.cwd || ''}${session.modelSpec ? ` • ${session.modelSpec}` : ''}`;
    const signature = liveTabSignature(session);
    if (tab.dataset.signature !== signature) {
      tab.dataset.signature = signature;
      tab.innerHTML = `
        ${sessionIsBusy(session) ? '<span class="live-tab-streaming-dot"></span>' : ''}
        ${pendingInteractionCount(session.id) ? `<span class="live-tab-ui-dot" title="Waiting for approval" aria-label="${pendingInteractionCount(session.id)} pending approvals">${pendingInteractionCount(session.id)}</span>` : ''}
        <span class="live-tab-title">${escapeHtml(session.sessionName || basename(session.cwd || ''))}</span>
        <span class="live-tab-model">${escapeHtml(compactModelLabel(session))}</span>
        <span class="live-tab-close" title="Close Tau tab">×</span>
      `;
      tab.querySelector('.live-tab-close')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeLiveSession(session.id);
      });
    }
    const currentAtIndex = liveTabsList.children[index];
    if (currentAtIndex !== tab) liveTabsList.insertBefore(tab, currentAtIndex || null);
  });
  for (const [id, tab] of existing) {
    if (!seen.has(id)) tab.remove();
  }
}

function restoreActiveLiveSession() {
  const saved = activeLiveSessionId && liveSessions.find(s => s.id === activeLiveSessionId);
  const next = saved || getMostRecentLiveSession();
  if (next) {
    selectLiveSession(next.id);
  } else {
    activeLiveSessionId = null;
    viewingActiveSession = false;
    activeLiveSessionFile = null;
    sidebar.clearActive();
    localStorage.removeItem('tau-active-live-session-id');
    state.reset();
    renderQueuedMessages();
    renderLiveTabs();
    updateLiveSessionInputState();
  }
}

// Identifies the latest snapshot load so a slow earlier response cannot
// replace a newer one for the same tab.
let liveSessionLoadToken = 0;

async function selectLiveSession(id: string) {
  const session = liveSessions.find(s => s.id === id);
  if (!session) return;
  const loadToken = ++liveSessionLoadToken;
  loadingSnapshot = null;
  // Selecting the shown tab again reloads it from the server.
  const reload = id === activeLiveSessionId && viewingActiveSession;
  if (reload) saveReadingPosition();
  else parkActiveView();
  const parked = parkedViews.get(id);
  parkedViews.delete(id);
  suspendCurrentDialogForTabSwitch(id);
  launcherPanel.hide();
  activeLiveSessionId = id;
  localStorage.setItem('tau-active-live-session-id', id);
  viewingActiveSession = true;
  renderLiveTabs();
  renderQueuedMessages();
  applyActiveSessionMetadata(session);
  if (parked && !reload) {
    restoreParkedView(id, parked, session);
    updateLiveSessionInputState();
    processQueuedExtensionUIRequest(id);
    flushQueue();
    return;
  }
  currentStreamingElement = null;
  currentStreamingThinking = '';
  currentStreamingText = '';
  currentEventSeq = 0;
  pendingAssistantError = null;
  retryStatusElement = null;
  state.reset();
  state.setStreaming(!!session.isStreaming);
  // A reload keeps the conversation on screen until the snapshot replaces it.
  if (reload) activeViewReady = false;
  else clearConversation();
  const requestedAtRevision = sessionStateRevisions.get(id) || 0;
  const position = loadPosition(id);
  const pending = { sessionId: id, events: [] as AppEvent[] };
  loadingSnapshot = pending;
  try {
    const params = new URLSearchParams({ tail: String(SNAPSHOT_TAIL_ENTRIES) });
    if (position) {
      params.set('include', String(position.entry));
      params.set('epoch', String(position.epoch));
    }
    const res = await fetch(`/api/live-sessions/${encodeURIComponent(id)}/snapshot?${params}`);
    const data = await res.json();
    if (loadToken !== liveSessionLoadToken || id !== activeLiveSessionId) return;
    if (loadingSnapshot === pending) loadingSnapshot = null;
    if (!res.ok || data.error) {
      handleLiveSessionClosed(id);
      throw new Error(data.error || 'Live session not found');
    }
    // Keep any scroll or jump to the bottom the reader made during the download.
    let appliedPosition = position;
    if (reload && shownHistoryEpoch !== undefined) {
      saveReadingPosition();
      appliedPosition = loadPosition(id);
    }
    applyLiveSessionSnapshot({ ...data, sessionId: id }, requestedAtRevision, appliedPosition);
    if (pending.events.length > 0) {
      for (const event of pending.events) handleRPCEvent(event, id);
      const live = liveSessions.find(s => s.id === id);
      if (live) {
        state.setStreaming(!!live.isStreaming);
        showTypingIndicator(!!live.isStreaming);
        updateUI();
      }
    }
  } catch (e) {
    if (loadingSnapshot === pending) loadingSnapshot = null;
    if (loadToken !== liveSessionLoadToken || id !== activeLiveSessionId) return;
    messageRenderer.renderError((e instanceof Error ? e.message : '') || 'Failed to load live session snapshot');
    return;
  }
  updateLiveSessionInputState();
  processQueuedExtensionUIRequest(id);
  flushQueue();
}

function applyActiveSessionMetadata(session: LiveSession) {
  if (!session) return;
  activeLiveSessionFile = session.sessionFile || null;
  sidebar.setActive(activeLiveSessionFile, session.id);
  // Server is canonical: session.model is always null or a full {provider,id}
  // object, so assign directly. No modelLabel/modelSpec string fallbacks.
  modelPickerController.setModelState(session.model || '', session.thinkingLevel || 'off');
}

async function closeLiveSession(id: string) {
  const session = liveSessions.find(s => s.id === id);
  if (!session) return;
  const hasQueuedMessages = messageQueue.some(cmd => cmd.sessionId === id);
  if (session.isStreaming || hasQueuedMessages) {
    const reason = session.isStreaming && hasQueuedMessages
      ? 'This Tau tab is streaming and has queued unsent messages. Close it, terminate the Pi session, and discard the queue?'
      : session.isStreaming
        ? 'This Tau tab is streaming. Close it and terminate the Pi session?'
        : 'This Tau tab has queued unsent messages. Close it and discard them?';
    if (!confirm(reason)) return;
  }
  try {
    await fetch(`/api/live-sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) {
    messageRenderer.renderError('Failed to close Tau tab');
  }
}

async function loadProjectChips() {
  if (!newLiveSessionProjects) return;
  newLiveSessionProjects.innerHTML = '';
  try {
    const res = await fetch('/api/projects');
    const data = await res.json();
    for (const project of data.projects || []) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'project-chip';
      chip.textContent = project.name;
      chip.title = project.path;
      chip.addEventListener('click', () => { newLiveSessionCwd.value = project.path; });
      newLiveSessionProjects.appendChild(chip);
    }
  } catch {}
}

// Model suggestions use the same list and matching as the status-bar model picker.
let newLiveSessionModels: Array<ModelRecord | string> = [];
// Suggestions wait for this, so text typed before the list arrives still gets them.
let newLiveSessionModelsLoaded: Promise<void> = Promise.resolve();

function loadNewLiveSessionModels() {
  newLiveSessionModelsLoaded = fetchNewLiveSessionModels();
}

async function fetchNewLiveSessionModels() {
  try {
    const res = await fetch('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'get_available_models', sessionId: null }) });
    const data = await res.json();
    if (data.success && data.data?.models) newLiveSessionModels = data.data.models;
  } catch {}
}

const cwdCompletion = attachCompletionList({
  input: newLiveSessionCwd,
  debounceMs: 100,
  continueAfterAccept: true,
  async getItems(text, signal) {
    const res = await fetch(`/api/complete/directories?prefix=${encodeURIComponent(text)}`, { signal });
    const data = await res.json();
    return (data.items || []).map((item: { name: string; path: string }) => ({ primary: item.name, value: `${item.path}/` }));
  },
});

const modelCompletion = attachCompletionList({
  input: newLiveSessionModel,
  highlightFirst: true,
  async getItems(text) {
    if (text.includes(':')) return [];
    await newLiveSessionModelsLoaded;
    return searchModels(normalizeModelList(newLiveSessionModels), text).map((model) => ({
      primary: model.id,
      badge: model.provider,
      meta: modelMeta(model),
      value: modelRef(model),
    }));
  },
});

function openNewLiveSessionModal(cwd?: string) {
  newLiveSessionOverlay?.classList.remove('hidden');
  newLiveSessionModal?.classList.remove('hidden');
  newLiveSessionSubmit.disabled = false;
  if (cwd) newLiveSessionCwd.value = cwd;
  else if (!newLiveSessionCwd.value) newLiveSessionCwd.value = liveSessions.find(s => s.id === activeLiveSessionId)?.cwd || '';
  loadProjectChips();
  loadNewLiveSessionModels();
  // A field the user has already moved to keeps the focus.
  requestAnimationFrame(() => {
    if (!newLiveSessionModal?.contains(document.activeElement)) newLiveSessionCwd?.focus();
  });
}

function closeNewLiveSessionModal() {
  cwdCompletion.close();
  modelCompletion.close();
  newLiveSessionOverlay?.classList.add('hidden');
  newLiveSessionModal?.classList.add('hidden');
}

liveTabAddBtn?.addEventListener('click', () => openNewLiveSessionModal());
document.getElementById('new-live-session-close')?.addEventListener('click', closeNewLiveSessionModal);
document.getElementById('new-live-session-cancel')?.addEventListener('click', closeNewLiveSessionModal);
newLiveSessionOverlay?.addEventListener('click', closeNewLiveSessionModal);
newLiveSessionForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const cwd = newLiveSessionCwd.value.trim();
  if (!cwd) return;
  newLiveSessionSubmit.disabled = true;
  newLiveSessionSubmit.textContent = 'Starting…';
  try {
    const res = await fetch('/api/live-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd, model: newLiveSessionModel.value.trim() }),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || 'Failed to create Tau tab');
    upsertLiveSession(data.session);
    closeNewLiveSessionModal();
    newLiveSessionModel.value = '';
    await selectLiveSession(data.session.id);
  } catch (err) {
    messageRenderer.renderError((err instanceof Error ? err.message : '') || 'Failed to create Tau tab');
  } finally {
    newLiveSessionSubmit.disabled = false;
    newLiveSessionSubmit.textContent = 'Create tab';
  }
});

// ═══════════════════════════════════════
// RPC event handlers
// ═══════════════════════════════════════

function clearRetryStatus() {
  retryStatusElement?.remove();
  retryStatusElement = null;
}

function showRetryStatus(event: AppEvent) {
  clearRetryStatus();
  const attempt = event.attempt ?? 1;
  const maxAttempts = event.maxAttempts ?? attempt;
  const delaySeconds = Math.max(1, Math.ceil((event.delayMs ?? 0) / 1000));
  const detail = event.errorMessage ? `\n${event.errorMessage}` : '';
  const element = document.createElement('div');
  element.className = 'system-message retry-message';
  element.textContent = `⚠️ Request failed. Retrying in ${delaySeconds}s (attempt ${attempt}/${maxAttempts})…${detail}`;
  messagesContainer.appendChild(element);
  retryStatusElement = element;
  messageRenderer.scrollToBottom();
}

function flushPendingAssistantError() {
  const pending = pendingAssistantError;
  pendingAssistantError = null;
  if (!pending) return;
  if (pending.element?.isConnected) {
    messageRenderer.appendMessageError(pending.element, pending.errorMessage);
    return;
  }
  // A snapshot might already have rendered this error from session history.
  const alreadyShown = Array.from(messagesContainer.querySelectorAll('.message-error'))
    .some(element => (element.textContent || '').includes(pending.errorMessage));
  if (!alreadyShown) messageRenderer.renderError(pending.errorMessage);
}

function handleAutoRetryStart(event: AppEvent) {
  // The failed reply is not final yet, so show retry progress instead of a
  // red error the user would see even when the retry succeeds. A failed reply
  // with no visible content would otherwise leave an empty bubble behind.
  const emptyContent = pendingAssistantError?.element?.querySelector('.message-content');
  if (pendingAssistantError?.element?.isConnected && emptyContent && !emptyContent.textContent?.trim()) {
    pendingAssistantError.element.remove();
  }
  pendingAssistantError = null;
  showRetryStatus(event);
}

function handleAutoRetryEnd(event: AppEvent) {
  clearRetryStatus();
  // "Retry cancelled" is the user stopping the retry, not a provider failure.
  const finalError = event.success === false && event.finalError !== 'Retry cancelled'
    ? event.finalError
    : undefined;
  if (finalError && !pendingAssistantError) {
    pendingAssistantError = { element: null, errorMessage: finalError };
  }
}

function handleRPCEvent(event: AppEvent, sessionId: string | null = null) {
  if (typeof event.eventSeq === 'number') {
    if (event.eventSeq <= currentEventSeq) return;
    currentEventSeq = event.eventSeq;
  }
  if (event.parentToolCallId !== undefined && (
    event.type === 'tool_execution_start' ||
    event.type === 'tool_execution_update' ||
    event.type === 'tool_execution_end'
  )) {
    toolCardRenderer.observeNestedCall(event);
    return;
  }

  switch (event.type) {
    case 'agent_start':
      pendingAssistantError = null;
      clearRetryStatus();
      handleAgentStart();
      break;
    case 'turn_start':
      handleAgentStart();
      break;
    case 'agent_settled':
      handleAgentSettled();
      break;
    case 'message_start':
      handleMessageStart(event.message as AppMessage);
      break;
    case 'message_update':
      handleMessageUpdate(event);
      break;
    case 'message_end':
      handleMessageEnd(event.message as AppMessage);
      break;
    case 'auto_retry_start':
      handleAutoRetryStart(event);
      break;
    case 'auto_retry_end':
      handleAutoRetryEnd(event);
      break;
    case 'tool_execution_start':
      handleToolExecutionStart(event);
      break;
    case 'tool_execution_update':
      handleToolExecutionUpdate(event);
      break;
    case 'tool_execution_end':
      handleToolExecutionEnd(event);
      break;
    case 'compaction_start':
      handleCompactionStart(event);
      break;
    case 'compaction_end':
      handleCompactionEnd(event);
      break;
    case 'summarization_retry_scheduled':
      handleSummaryRetryScheduled(event);
      break;
    case 'summarization_retry_attempt_start':
      handleSummaryRetryAttemptStart();
      break;
    case 'extension_ui_request':
      handleExtensionUIRequest(event, sessionId);
      break;
    case 'extension_error':
      messageRenderer.renderError(`Extension error: ${event.error}`);
      break;
    case 'session_name':
      // Auto-title: update sidebar with new session name
      if (event.name) {
        sidebar.setActiveSessionName(event.name);
      }
      break;
  }
}

function stopCompactionElapsedTimer() {
  if (compactionElapsedTimer !== null) clearInterval(compactionElapsedTimer);
  compactionElapsedTimer = null;
}

/** Forget the running row. Callers that clear the transcript also drop it. */
function resetCompactionRow() {
  stopCompactionElapsedTimer();
  compactionRow = null;
}

/** Draw the running row at the end of the transcript, replacing an earlier one. */
function showRunningCompaction(reason: string, startedAt: number) {
  const state: RunningCompaction = { status: 'running', reason, startedAt };
  const element = compactionRow?.element.isConnected ? compactionRow.element : document.createElement('div');
  messagesContainer.querySelector('.welcome')?.remove();
  renderCompactionRow(state, element);
  messagesContainer.appendChild(element);
  compactionRow = { element, state };
  startCompactionElapsedTimer();
  scrollToBottom();
}

// Show how long the running compaction has taken, so a slow one does not look stuck.
function startCompactionElapsedTimer() {
  stopCompactionElapsedTimer();
  compactionElapsedTimer = setInterval(() => {
    const elapsed = compactionRow?.element.querySelector('.compaction-elapsed');
    if (!compactionRow?.element.isConnected || !elapsed) return stopCompactionElapsedTimer();
    elapsed.textContent = formatElapsed(Date.now() - (compactionRow.state.startedAt ?? Date.now()));
  }, 1000);
}

function updateRunningCompaction(retry: SummaryRetry) {
  if (!compactionRow?.element.isConnected) return;
  compactionRow.state = { ...compactionRow.state, retry };
  renderCompactionRow(compactionRow.state, compactionRow.element);
}

function handleCompactionStart(event: AppEvent) {
  // A reply can compact before agent_start. Keep its queue waiting until
  // agent_settled, not just until the compaction finishes.
  if (event.reason === 'threshold' || event.reason === 'overflow') {
    state.setStreaming(true);
    showTypingIndicator(true);
  }
  hideCompactButton();
  showRunningCompaction(String(event.reason || 'manual'), Date.now());
  updateUI();
}

function handleSummaryRetryScheduled(event: AppEvent) {
  updateRunningCompaction({
    attempt: Number(event.attempt) || 1,
    maxAttempts: Number(event.maxAttempts) || Number(event.attempt) || 1,
    delayMs: Number(event.delayMs) || 0,
  });
}

function handleSummaryRetryAttemptStart() {
  const retry = compactionRow?.state.retry;
  if (retry) updateRunningCompaction({ ...retry, started: true });
}

function handleCompactionEnd(event: AppEvent) {
  const result = event.result as CompactionResult | undefined;
  let finished: CompactionRowState;
  if (result && event.aborted !== true) {
    finished = {
      status: 'done',
      summary: typeof result.summary === 'string' ? result.summary : '',
      tokensBefore: result.tokensBefore,
      estimatedTokensAfter: result.estimatedTokensAfter,
      willRetry: event.willRetry === true,
    };
  } else if (event.aborted === true) {
    finished = { status: 'cancelled' };
  } else {
    finished = { status: 'failed', errorMessage: event.errorMessage };
  }
  const element = compactionRow?.element.isConnected ? compactionRow.element : null;
  resetCompactionRow();
  const row = renderCompactionRow(finished, element ?? undefined);
  if (!element) messagesContainer.appendChild(row);
  messageRenderer.scrollToBottom();
  if (finished.status === 'done') {
    // Usage from before the compaction no longer describes the context.
    // Show Pi's estimate until the next reply reports real usage.
    const estimate = typeof result?.estimatedTokensAfter === 'number' ? result.estimatedTokensAfter : 0;
    lastInputTokens = estimate;
    contextTokensEstimated = estimate > 0;
  }
  updateContextPill();
  updateUI();
  void sessionStatsCard.refresh();
}

function handleAgentStart() {
  state.setStreaming(true);
  showTypingIndicator(true);
  updateUI();
}

function handleAgentSettled() {
  toolCardRenderer.settleNestedCalls();
  const wasStreaming = state.isStreaming;
  clearRetryStatus();
  flushPendingAssistantError();
  state.setStreaming(false);
  showTypingIndicator(false);
  currentStreamingElement = null;
  currentStreamingThinking = '';
  currentStreamingText = '';
  updateUI();

  // Pi has finished its end hooks, compaction and queued continuations.
  // Neither turn_end nor agent_end establishes idle. Fetch post-operation
  // stats only after agent_settled.
  if (wasStreaming) void sessionStatsCard.refresh();

  // Notify via tab title if unfocused, once per completed operation.
  if (wasStreaming && !hasFocus) {
    unreadCount++;
    document.title = `(${unreadCount}) ● ${originalTitle}`;

  }
}

function rememberToolDefinitions(message: AppMessage) {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return;
  for (const block of message.content) {
    if (block.type === 'toolCall' && block.id) {
      toolCardRenderer.rememberRoot({ toolCallId: block.id, toolName: block.name, args: block.arguments });
    }
  }
}

function handleMessageStart(message: AppMessage) {
  rememberToolDefinitions(message);
  if (message.role === 'assistant') {
    pendingAssistantError = null;
    clearRetryStatus();
    currentStreamingText = '';
    currentStreamingThinking = '';
    currentStreamingElement = messageRenderer.renderAssistantMessage(
      { content: '' },
      true
    );
  } else if (message.role === 'user') {
    // User messages can echo back via backend events; only render if we did
    // not just send this message ourselves.
    if (!lastSentMessage || getMessageText(message) !== lastSentMessage) {
      const content = getMessageText(message);
      if (content) {
        messageRenderer.renderUserMessage({ content });
      }
    }
    lastSentMessage = null;
  }
}

function getMessageText(message: AppMessage) {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  }
  return '';
}

function getMessageThinking(message: AppMessage) {
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .filter(b => b.type === 'thinking')
    .map(b => b.thinking || b.text || '')
    .filter(Boolean)
    .join('\n');
}

function handleMessageUpdate(event: AppEvent) {
  if (typeof event.message === 'object') rememberToolDefinitions(event.message);
  const { assistantMessageEvent } = event;
  if (!assistantMessageEvent) return;

  if (assistantMessageEvent.type !== 'thinking_delta' && assistantMessageEvent.type !== 'text_delta') return;

  if (assistantMessageEvent.type === 'thinking_delta') {
    if (!currentStreamingElement) {
      currentStreamingElement = messageRenderer.renderAssistantMessage({ content: '' }, true);
    }
    currentStreamingThinking += assistantMessageEvent.delta;
    if (currentStreamingElement) {
      messageRenderer.updateStreamingThinking(currentStreamingElement, currentStreamingThinking);
    }
  } else if (assistantMessageEvent.type === 'text_delta') {
    if (!currentStreamingElement) {
      currentStreamingElement = messageRenderer.renderAssistantMessage({ content: '' }, true);
    }
    currentStreamingText += assistantMessageEvent.delta;
    if (currentStreamingElement) {
      messageRenderer.updateStreamingMessage(
        currentStreamingElement,
        currentStreamingText
      );
    }
  }
}

function handleMessageEnd(message: AppMessage) {
  if (message?.role === 'toolResult') {
    if (message.toolCallId) {
      toolCardRenderer.reconcileToolResult(message.toolCallId, {
        content: Array.isArray(message.content) ? message.content : [],
        nestedCalls: message.nestedCalls,
      }, message.isError ?? false);
    }
    return;
  }
  if (message?.role !== 'assistant') return;
  rememberToolDefinitions(message);
  let finishedElement = currentStreamingElement;
  if (!currentStreamingElement) {
    finishedElement = messageRenderer.renderAssistantMessage(message, false, true);
  }
  if (currentStreamingElement) {
    finishedElement = currentStreamingElement;
    // If this client attached mid-stream, local deltas may be incomplete. The
    // message_end payload is authoritative, so refresh the streaming DOM from it
    // before finalizing.
    const finalText = getMessageText(message);
    const finalThinking = getMessageThinking(message);
    if (finalText && finalText.length >= currentStreamingText.length) {
      currentStreamingText = finalText;
      messageRenderer.updateStreamingMessage(currentStreamingElement, currentStreamingText);
    }
    if (finalThinking && finalThinking.length >= currentStreamingThinking.length) {
      currentStreamingThinking = finalThinking;
      messageRenderer.updateStreamingThinking(currentStreamingElement, currentStreamingThinking);
    }

    // Pass usage info for cost display
    const usage = message?.usage || null;
    // Pass thinking and text so finalize renders each in its own place
    messageRenderer.finalizeStreamingMessage(currentStreamingElement, usage, currentStreamingThinking, currentStreamingText);
    currentStreamingElement = null;
    currentStreamingThinking = '';
    currentStreamingText = '';

    // Track session cost and tokens
    if (usage?.cost?.total) {
      sessionTotalCost += usage.cost.total;
    }
    if (usage?.input) {
      lastInputTokens = usage.input + (usage.cacheRead || 0);
      contextTokensEstimated = false;
      lastUsage = usage;
    }
    updateContextPill();
    showNewMessageBadge();
  }

  // Hold the error until agent_settled: an auto-retry may still replace this
  // failed reply, and only the final failure should be shown inline.
  if (message.stopReason === 'error') {
    pendingAssistantError = { element: finishedElement, errorMessage: message.errorMessage || 'Request failed' };
  } else {
    pendingAssistantError = null;
  }
}

function handleToolExecutionStart(event: AppEvent) {
  const { toolCallId, toolName, args } = event;
  if (!toolCallId) return;

  state.addToolExecution(toolCallId, {
    toolName,
    args,
    status: 'pending',
  });

  const exec = state.getToolExecution(toolCallId);
  if (exec) toolCardRenderer.createToolCard(exec as ToolExecution);
}

function handleToolExecutionUpdate(event: AppEvent) {
  const { toolCallId, partialResult } = event;
  if (!toolCallId) return;
  const output = formatToolOutput(partialResult);

  state.updateToolExecution(toolCallId, {
    status: 'streaming',
    output,
  });

  const exec = state.getToolExecution(toolCallId);
  if (exec) toolCardRenderer.updateToolCard(exec as ToolExecution);
}

function handleToolExecutionEnd(event: AppEvent) {
  const { toolCallId, result, isError } = event;
  if (!toolCallId) return;
  const output = formatToolOutput(result);

  state.updateToolExecution(toolCallId, {
    status: isError ? 'error' : 'complete',
    output,
    isError,
  });

  toolCardRenderer.finalizeToolCard(toolCallId, result as ToolResult, isError ?? false);
}

function pendingInteractionCount(sessionId: string) {
  return liveSessions.find(session => session.id === sessionId)?.pendingInteractionCount || 0;
}

function reconcileInteractionState(next: InteractionState) {
  if (!liveSessions.some(session => session.id === next.sessionId)) return;
  const current = interactionStates.get(next.sessionId);
  // HTTP snapshots and WebSocket updates can cross in flight. In particular,
  // an older snapshot must never recreate a request another client answered.
  if (current && next.interactionRevision <= current.interactionRevision) return;
  interactionStates.set(next.sessionId, next);
  const visible = dialogHandler.currentRequest;
  if (visible?.sessionId === next.sessionId && !next.pendingDialogs.some(request => request.id === visible.id)) {
    // Server resolution is not a user cancellation; never send another reply.
    dialogHandler.clearCurrentDialog();
  }
  processQueuedExtensionUIRequest(next.sessionId);
  renderLiveTabs();
}

function queueExtensionUIRequest(event: AppEvent, sessionId: string) {
  // Response-bearing requests arrive only through the full server registry.
  // Preserve the existing background-tab behavior for transient notifications.
  if (event.method !== 'notify') return;
  if (!pendingExtensionUIRequests.some(req => req.sessionId === sessionId && req.event.id === event.id)) {
    pendingExtensionUIRequests.push({ sessionId, event });
  }
}

function processQueuedExtensionUIRequest(sessionId = activeLiveSessionId) {
  if (!sessionId || !viewingActiveSession || sessionId !== activeLiveSessionId) return;
  const notifications = pendingExtensionUIRequests.filter(request => request.sessionId === sessionId);
  pendingExtensionUIRequests = pendingExtensionUIRequests.filter(request => request.sessionId !== sessionId);
  for (const { event } of notifications) handleExtensionUIRequest(event, sessionId);
  if (dialogHandler.currentRequest) return;
  const request = interactionStates.get(sessionId)?.pendingDialogs.find(request => request.expiresAt === undefined || request.expiresAt > Date.now());
  if (request) handleExtensionUIRequest(request, sessionId);
}

function suspendCurrentDialogForTabSwitch(nextSessionId: string) {
  const current = dialogHandler.currentRequest;
  if (!current?.sessionId || current.sessionId === nextSessionId) return;
  // The request remains in its session's registry, including its deadline.
  dialogHandler.clearCurrentDialog();
}

function handleExtensionUIRequest(event: AppEvent, sessionId: string | null = null) {
  const request = (sessionId ? { ...event, sessionId } : event) as DialogRequest;
  switch (event.method) {
    case 'select':
      dialogHandler.showSelect(request);
      break;
    case 'confirm':
      dialogHandler.showConfirm(request);
      break;
    case 'input':
      dialogHandler.showInput(request);
      break;
    case 'editor':
      dialogHandler.showEditor(request);
      break;
    case 'notify':
      dialogHandler.showNotification(request);
      break;
    default:
      console.warn('[App] Unknown extension UI method:', event.method);
  }
}

function formatToolOutput(result: unknown) {
  if (!result) return '';

  const r = result as { content?: MessageContentBlock[] };
  if (r.content && Array.isArray(r.content)) {
    // Images show below the output once the tool finishes.
    return r.content
      .filter((block) => block.type !== 'image')
      .map((block) => {
        if (block.type === 'text') return block.text;
        return JSON.stringify(block);
      })
      .join('\n');
  }

  return JSON.stringify(result, null, 2);
}

// ═══════════════════════════════════════
// Input handling — textarea with auto-resize
// ═══════════════════════════════════════

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendMessage();
});

// `@` and `/` suggestions. This is set up before the Enter handler below: an
// open menu handles Enter, Tab, Escape and the arrow keys itself, and no later
// listener on the input sees them.
const composerCompletion = setupComposerCompletion({
  input: messageInput,
  anchor: messageInput.parentElement!,
  getSessionId: () => (viewingActiveSession && liveSessions.some(session => session.id === activeLiveSessionId) ? activeLiveSessionId : null),
});

messageInput.addEventListener('keydown', (e) => {
  if (isImeComposition(e)) return;
  // Enter sends, Shift+Enter inserts newline
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// Auto-resize textarea
messageInput.addEventListener('input', () => {
  messageInput.style.height = 'auto';
  messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
});

// ═══════════════════════════════════════
// Attachments (images)
// ═══════════════════════════════════════

const attachBtn = document.getElementById('attach-btn')!;
const imageInput = document.getElementById('image-input')!;
const imagePreviews = document.getElementById('image-previews')!;

let pendingImages: PendingImage[] = [];     // { data: base64, mimeType }

const MAX_IMAGE_DIM = 2048;
const VALID_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function processImageFile(file: File): Promise<PendingImage> {
  return new Promise((resolve, reject) => {
    const mimeType = VALID_MIME_TYPES.includes(file.type) ? file.type : 'image/png';

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
          const scale = MAX_IMAGE_DIM / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')?.drawImage(img, 0, 0, width, height);

        const outputMime = (mimeType === 'image/jpeg') ? 'image/jpeg' : 'image/png';
        const quality = (outputMime === 'image/jpeg') ? 0.85 : undefined;
        const dataUrl = canvas.toDataURL(outputMime, quality);
        const base64 = dataUrl.split(',')[1];
        if (!base64) { reject(new Error('Failed to encode image')); return; }
        resolve({ data: base64, mimeType: outputMime });
      };
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

async function addAttachments(files: FileList | File[]) {
  const list = Array.from(files);            // snapshot before any await
  for (const file of list) {
    if (!file.type.startsWith('image/')) continue;
    try {
      pendingImages.push(await processImageFile(file));
    } catch (e) {
      console.error('[Tau] Image processing failed:', e);
    }
  }
  renderAttachmentPreviews();
}

attachBtn.addEventListener('click', () => imageInput.click());

imageInput.addEventListener('change', () => {
  addAttachments(imageInput.files ?? []);
  imageInput.value = '';
});

// Drag & drop on input
messageInput.addEventListener('dragover', (e) => { e.preventDefault(); });
messageInput.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer && e.dataTransfer.files.length > 0) addAttachments(e.dataTransfer.files);
});

// Paste images
messageInput.addEventListener('paste', (e) => {
  if (!e.clipboardData) return;
  const files: File[] = [];
  for (const item of e.clipboardData.items) {
    if (!item.type.startsWith('image/')) continue;
    files.push(item.getAsFile() as File);
  }
  if (files.length) addAttachments(files);
});

function makeRemoveBtn(onClick: () => void) {
  const btn = document.createElement('button');
  btn.className = 'image-preview-remove';
  btn.setAttribute('aria-label', 'Remove');
  btn.textContent = '✕';
  btn.addEventListener('click', onClick);
  return btn;
}

function renderAttachmentPreviews() {
  imagePreviews.innerHTML = '';
  if (!pendingImages.length) { imagePreviews.classList.add('hidden'); return; }
  imagePreviews.classList.remove('hidden');

  pendingImages.forEach((img, i) => {
    const el = document.createElement('div');
    el.className = 'image-preview';
    const thumb = document.createElement('img');
    thumb.src = `data:${img.mimeType};base64,${img.data}`;
    el.appendChild(thumb);
    el.appendChild(makeRemoveBtn(() => { pendingImages.splice(i, 1); renderAttachmentPreviews(); }));
    imagePreviews.appendChild(el);
  });
}

// ═══════════════════════════════════════
// Send message (with images)
// ═══════════════════════════════════════

let messageQueue: QueuedCommand[] = [];

function sendMessage() {
  const message = messageInput.value.trim();
  if (!message && pendingImages.length === 0) return;

  // Pi runs /compact only in its terminal UI, so Tau runs it here instead
  // of sending the text to the model.
  const compactCommand = parseCompactCommand(message);
  if (compactCommand) {
    if (pendingImages.length > 0) {
      showCompactionNote('Compaction cannot use attached images. Remove them to compact.');
      return;
    }
    // A refused /compact stays in the input so the user can send it again.
    if (requestCompaction(compactCommand.customInstructions)) {
      composerCompletion.close();
      messageInput.value = '';
      messageInput.style.height = 'auto';
    }
    return;
  }

  if (handleTerminalCommand(message)) return;

  composerCompletion.close();
  messageInput.value = '';
  messageInput.style.height = 'auto';

  const cmd: QueuedCommand = { type: 'prompt', message: message || '(see attached image)' };

  if (pendingImages.length > 0) {
    cmd.images = pendingImages.map(img => {
      console.log(`[Tau] Sending image: mimeType=${img.mimeType}, dataLen=${img.data?.length}`);
      return { type: 'image', data: img.data, mimeType: img.mimeType || 'image/png' };
    });
    pendingImages = [];
  }

  renderAttachmentPreviews();

  if (!activeLiveSessionId) {
    messageRenderer.renderError('Create or select a Tau tab first.');
    updateLiveSessionInputState();
    return;
  }

  cmd.sessionId = activeLiveSessionId;
  lastSentMessage = message;
  // The reader wants to see what they just sent and the reply to it. A queued
  // message follows too, until the reader scrolls up again.
  bottomFollower.setFollowing(true);

  if (state.isStreaming || sessionHasPendingWork(activeLiveSessionId)) {
    // Queue it for the current Tau tab only; do not let tab switches retarget it.
    messageQueue.push(cmd);
    renderQueuedMessages();
    bottomFollower.scrollToBottom();
    return;
  }

  messageRenderer.renderUserMessage({ content: message, images: cmd.images });
  cmd.id = `prompt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  sentPrompts.set(cmd.id, activeLiveSessionId);
  wsClient.send(cmd);
}

/**
 * Pi's RPC prompt does not run the built-in commands of its terminal. Tau runs
 * the ones it has a feature for, and for the rest it keeps the text in the
 * input and says why it was not sent. Returns true when the message was
 * handled here, and false when it should go to Pi.
 */
function handleTerminalCommand(message: string): boolean {
  const name = slashCommandName(message);
  const sessionId = viewingActiveSession ? activeLiveSessionId : null;
  if (!name || !sessionId || !isTauHandledName(name)) return false;
  // A command that Pi lists always goes to Pi, so Pi's list must be known.
  if (!composerCompletion.hasCommands(sessionId)) {
    // Send it once the list is read, unless the user has since changed the
    // text or the tab, so a draft is never sent without Enter.
    void composerCompletion.loadCommands(sessionId).then(() => {
      const stillViewing = viewingActiveSession ? activeLiveSessionId : null;
      if (stillViewing === sessionId && messageInput.value.trim() === message) sendMessage();
    });
    return true;
  }
  const action = resolveSlashCommand(message, composerCompletion.commandNames(sessionId));
  if (action.kind === 'prompt') return false;
  if (action.kind === 'blocked') {
    showCommandNote(blockedCommandNote(action));
    return true;
  }
  composerCompletion.close();
  messageInput.value = '';
  messageInput.style.height = 'auto';
  if (action.name === 'tree') void treeViewController.open();
  else if (action.name === 'export') void rpcExportHtml();
  else if (action.name === 'session') void showSessionStats();
  else modelPickerController.open();
  return true;
}

/** A short note in the transcript about a command. A newer note replaces the previous one. */
function showCommandNote(text: string) {
  messagesContainer.querySelector('.command-note')?.remove();
  const note = document.createElement('div');
  note.className = 'system-message command-note';
  note.textContent = text;
  messagesContainer.appendChild(note);
  messageRenderer.scrollToBottom();
}

/** A short note in the transcript. A newer note replaces the previous one. */
function showCompactionNote(text: string) {
  messagesContainer.querySelector('.compaction-refused')?.remove();
  const note = document.createElement('div');
  note.className = 'system-message compaction-refused';
  note.textContent = text;
  messagesContainer.appendChild(note);
  messageRenderer.scrollToBottom();
}

function isCompacting(sessionId: string) {
  return compactRequests.has(sessionId) || !!liveSessions.find(session => session.id === sessionId)?.compaction;
}

/**
 * Ask Pi to compact the viewed tab. Used by the palette, the header button
 * and `/compact`. Returns false, after showing why, when the tab is busy:
 * Pi's compact would abort a running reply, and a click must never throw a
 * reply away. The transcript row is driven by Pi's compaction events.
 */
function requestCompaction(customInstructions?: string) {
  if (!viewingActiveSession || !activeLiveSessionId) {
    messageRenderer.renderError('Select a live Tau tab first.');
    return false;
  }
  const sessionId = activeLiveSessionId;
  if (isCompacting(sessionId)) {
    showCompactionNote('Compaction is already running.');
    return false;
  }
  if (state.isStreaming || sessionHasPendingWork(sessionId)) {
    showCompactionNote('Wait for the reply to finish, or stop it first.');
    return false;
  }
  messagesContainer.querySelector('.compaction-refused')?.remove();
  compactRequests.add(sessionId);
  hideCompactButton();
  renderLiveTabs();
  updateUI();
  void sendCompactRequest(sessionId, customInstructions);
  return true;
}

// Pi answers only after compaction ends. Once Pi has started, its events
// already report the outcome, so the reply only reports a failure to start.
async function sendCompactRequest(sessionId: string, customInstructions?: string) {
  const startsBefore = compactionStarts.get(sessionId) || 0;
  let failure: string | null = null;
  try {
    const response = await fetch('/api/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'compact', sessionId, ...(customInstructions ? { customInstructions } : {}) }),
    });
    const data = await response.json();
    if (!data.success && !data.compactionStarted) failure = data.error || 'Pi did not start compacting';
  } catch (error) {
    failure = error instanceof Error && error.message ? error.message : 'Could not reach the server';
  } finally {
    compactRequests.delete(sessionId);
  }
  if (failure && (compactionStarts.get(sessionId) || 0) !== startsBefore) failure = null;
  renderLiveTabs();
  if (viewingActiveSession && activeLiveSessionId === sessionId) {
    if (failure) messageRenderer.renderError(`Could not compact: ${failure}`);
    updateContextPill();
    updateUI();
  }
}

const queuedMessagesEl = document.getElementById('queued-messages')!;

function renderQueuedMessages() {
  queuedMessagesEl.innerHTML = '';
  const uncertain = activeLiveSessionId ? queuedPrompts.get(activeLiveSessionId) : undefined;
  if (uncertain?.uncertain) {
    const el = document.createElement('div');
    el.className = 'queued-msg';
    el.innerHTML = `<span class="queued-msg-label">Delivery uncertain</span><span class="queued-msg-text">${escapeHtml(uncertain.command.message || '')}</span>`;
    el.title = 'The acknowledgement was lost. This instruction may have run. Waiting for confirmed execution or completion before sending more.';
    queuedMessagesEl.appendChild(el);
  }
  if (messageQueue.length === 0 && !uncertain?.uncertain) {
    queuedMessagesEl.classList.add('hidden');
    return;
  }
  queuedMessagesEl.classList.remove('hidden');
  messageQueue.forEach((cmd, i) => {
    if (cmd.sessionId !== activeLiveSessionId) return;
    const el = document.createElement('div');
    el.className = 'queued-msg';
    el.innerHTML = `
      <span class="queued-msg-label">${cmd.error ? 'Not sent' : 'Queued'}</span>
      <span class="queued-msg-text">${escapeHtml(cmd.message || '')}</span>
      ${cmd.error ? '<button class="queued-msg-retry" type="button">Retry</button>' : ''}
      <button class="queued-msg-cancel" title="Cancel">×</button>
    `;
    el.title = cmd.error || '';
    el.querySelector('.queued-msg-retry')?.addEventListener('click', () => {
      delete cmd.error;
      renderQueuedMessages();
      flushQueue();
    });
    el.querySelector('.queued-msg-cancel')?.addEventListener('click', () => {
      messageQueue.splice(i, 1);
      renderQueuedMessages();
    });
    queuedMessagesEl.appendChild(el);
  });
  queuedMessagesEl.classList.toggle('hidden', queuedMessagesEl.children.length === 0);
}

function escapeHtml(text: string) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function flushQueue() {
  if (applyingMissedEvents || !activeLiveSessionId || state.isStreaming || sessionHasPendingWork(activeLiveSessionId)) return;
  const idx = messageQueue.findIndex(cmd => cmd.sessionId === activeLiveSessionId);
  if (idx >= 0) {
    if (messageQueue[idx].error) return; // A failed instruction needs an explicit retry or cancellation.
    const [cmd] = messageQueue.splice(idx, 1);
    lastSentMessage = cmd.message ?? null;
    messageRenderer.renderUserMessage({ content: cmd.message, images: cmd.images });
    renderQueuedMessages();
    // Paired settled/metadata updates may arrive before Pi starts this
    // prompt. Keep only one queued dispatch in flight for each session.
    const id = `queued_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const queued: QueuedDispatch = { id, command: cmd, started: false, accepted: false };
    queuedPrompts.set(activeLiveSessionId, queued);
    void dispatchQueuedPrompt(activeLiveSessionId, queued);
  }
}

// Dispatch over HTTP rather than the WebSocket: a closed socket drops a send
// silently, which would leave this session's queue locked with no error and
// no Retry. Only explicit rejection permits replay; a lost HTTP response can
// hide successful delivery and must preserve the dispatch lock.
async function dispatchQueuedPrompt(sessionId: string, queued: QueuedDispatch) {
  let rejected = false;
  try {
    const response = await fetch('/api/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...queued.command, id: queued.id }),
    });
    const data = await response.json();
    rejected = response.ok && data.success === false && data.delivery === 'rejected';
    if (!response.ok || !data.success) throw new Error(data.error || 'Queued instruction failed');
    if (queuedPrompts.get(sessionId) !== queued) return; // Already settled or the tab closed.
    queued.accepted = true;
    // Pi acknowledges prompt acceptance before agent_start, not completion.
    // Keep the dispatch locked until settled. Slash commands may never start
    // an agent operation, so ask Pi for fresh state after acceptance instead.
    void reconcileAcceptedPrompt(sessionId, queued);
  } catch (error) {
    if (queuedPrompts.get(sessionId) !== queued) return;
    if (!rejected || queued.started) {
      queued.uncertain = true;
      renderQueuedMessages();
      // Observed execution is enough to reconcile, even without the HTTP ack.
      // Without it, idle alone cannot prove that a delayed POST will not run.
      if (queued.started) void reconcileAcceptedPrompt(sessionId, queued);
      return;
    }
    queuedPrompts.delete(sessionId);
    queued.command.error = error instanceof Error && error.message ? error.message : 'Queued instruction failed';
    messageQueue.unshift(queued.command);
    renderQueuedMessages();
    if (viewingActiveSession && activeLiveSessionId === sessionId) {
      messageRenderer.renderError(queued.command.error);
      updateUI();
    }
  }
}

// `afterReconnect` releases the lock even when agent_start was observed: the
// matching agent_settled may have been lost with the socket, and Pi's fresh
// idle answer is then the only completion signal this browser will get.
async function reconcileAcceptedPrompt(sessionId: string, queued: QueuedDispatch, afterReconnect = false) {
  if (queuedPrompts.get(sessionId) !== queued) return;
  // Remember reconnects during delivery, but never treat idle as completion
  // until Pi has acknowledged the prompt or execution has been observed.
  if (afterReconnect) queued.reconcileAfterReconnect = true;
  if ((!queued.accepted && !queued.started) || queued.reconciling) return;
  clearTimeout(queued.retryTimer);
  queued.retryTimer = undefined;
  queued.reconciling = true;
  try {
    const response = await fetch('/api/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'get_state', sessionId, refresh: true }),
    });
    const data = await response.json();
    const idle = response.ok && data.success && data.data?.isStreaming === false && data.data?.isCompacting === false;
    if (idle && (queued.reconcileAfterReconnect || queued.uncertain || !queued.started) && queuedPrompts.get(sessionId) === queued) {
      queuedPrompts.delete(sessionId);
      renderQueuedMessages();
      if (viewingActiveSession && activeLiveSessionId === sessionId) {
        toolCardRenderer.settleNestedCalls();
        updateUI();
      }
    }
  } catch {
    // Without an idle acknowledgement, leave the next instruction queued.
  } finally {
    queued.reconciling = false;
    // Slash commands need not emit agent_settled, and interrupted delivery or
    // reconnects may have missed it. Retry only the read, never the prompt. The identity
    // check also makes a pending retry harmless after settlement or tab close.
    if (queuedPrompts.get(sessionId) === queued && (queued.reconcileAfterReconnect || queued.uncertain || !queued.started)) {
      queued.retryTimer = setTimeout(() => void reconcileAcceptedPrompt(sessionId, queued), 1000);
    }
  }
}

function abortState(sessionId: string) {
  return localAbortStates.get(sessionId) || liveSessions.find(session => session.id === sessionId)?.abortState || 'idle';
}

function sessionHasPendingWork(sessionId: string) {
  return queuedPrompts.has(sessionId) || isCompacting(sessionId) || pendingInteractionCount(sessionId) > 0 || (abortState(sessionId) === 'stopping' && !settledWhileStopping.has(sessionId));
}

function abortActiveSession() {
  if (!viewingActiveSession || !activeLiveSessionId) return;
  const sessionId = activeLiveSessionId;
  if (abortRequests.has(sessionId)) return;
  const revision = operationRevisions.get(sessionId) || 0;
  localAbortStates.set(sessionId, 'stopping');
  settledWhileStopping.delete(sessionId);
  updateUI();
  const request = (async () => {
    try {
      const response = await fetch('/api/rpc', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'abort', sessionId }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Pi did not acknowledge the stop');
      localAbortStates.delete(sessionId);
      const session = liveSessions.find(session => session.id === sessionId);
      // A queued instruction may already have started after agent_settled.
      // This HTTP response belongs to the operation we originally stopped.
      if (session && (operationRevisions.get(sessionId) || 0) === revision) {
        session.abortState = 'idle';
        session.isStreaming = false;
        if (viewingActiveSession && activeLiveSessionId === sessionId) {
          state.setStreaming(false);
          toolCardRenderer.settleNestedCalls();
          showTypingIndicator(false);
        }
      }
    } catch (error) {
      if (liveSessions.some(session => session.id === sessionId) && (operationRevisions.get(sessionId) || 0) === revision) {
        const message = error instanceof Error ? error.message : 'Could not request a stop';
        localAbortStates.set(sessionId, /timed?\s*out|timeout/i.test(message) ? 'timed_out' : 'failed');
        if (viewingActiveSession && activeLiveSessionId === sessionId) messageRenderer.renderError(`Stop was not confirmed: ${message}`);
      }
    } finally {
      abortRequests.delete(sessionId);
      if (viewingActiveSession && activeLiveSessionId === sessionId) updateUI();
    }
  })();
  abortRequests.set(sessionId, request);
}

abortBtn.addEventListener('click', abortActiveSession);

// Command Palette
const commandPaletteController = setupCommandPalette([
  { icon: '🌳', label: 'Session tree', desc: 'Jump to any earlier point in the session tree', action: () => { void treeViewController.open(); } },
  { icon: '🗜️', label: 'Compact', desc: 'Compact context to save tokens', action: () => { requestCompaction(); } },
  { icon: '📋', label: 'Export HTML', desc: 'Export session as HTML file', action: () => rpcExportHtml() },
  { icon: '📊', label: 'Session Stats', desc: 'Show session statistics', action: () => showSessionStats() },
  { icon: '⬇️', label: 'Expand All Tools', desc: 'Expand all tool cards', action: () => toolCardRenderer.expandAll() },
  { icon: '⬆️', label: 'Collapse All Tools', desc: 'Collapse all tool cards', action: () => toolCardRenderer.collapseAll() },
]);

async function rpcCommand(cmd: RpcCommand, statusMsg = '') {
  try {
    const backendLocalCommands = new Set(['get_auth', 'set_auth', 'get_available_models']);
    const needsLiveSession = !cmd.sessionId && !cmd.filePath && !backendLocalCommands.has(cmd.type);
    if (needsLiveSession && (!viewingActiveSession || !activeLiveSessionId)) {
      const error = 'Select a live Tau tab first.';
      setStatusMessage(error, wsClient.ws?.readyState === WebSocket.OPEN ? 'Connected' : 'Disconnected', 3000);
      return { type: 'response', command: cmd.type, success: false, error };
    }
    if (!cmd.sessionId && viewingActiveSession && activeLiveSessionId) cmd = { ...cmd, sessionId: activeLiveSessionId };
    if (statusMsg) setStatusMessage(statusMsg);
    const resp = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
    });
    const data = await resp.json();
    if (data.success) {
      setStatusMessage('Done', 'Connected', 2000);
    } else {
      setStatusMessage(data.error || 'Failed', 'Connected', 3000);
    }
    return data;
  } catch (e) {
    setStatusMessage('Error', 'Connected', 3000);
  }
}

async function rpcExportHtml() {
  const data = await rpcCommand({ type: 'export_html' }, 'Exporting...');
  if (data?.success && data.data?.path) {
    setStatusMessage(`Exported: ${data.data.path}`, 'Connected', 4000);
  }
}

async function showSessionStats() {
  const data = await rpcCommand({ type: 'get_session_stats' }, 'Loading stats...');
  if (data?.success && data.data) {
    const s = data.data;
    const lines = [
      `📊 Session Stats`,
      `Messages: ${s.totalMessages} (${s.userMessages} user, ${s.assistantMessages} assistant)`,
      `Tool calls: ${s.toolCalls}`,
    ];
    if (s.tokens) {
      lines.push(`Context: ~${(s.tokens.input / 1000).toFixed(1)}k tokens`);
    }
    messageRenderer.renderSystemMessage(lines.join('\n'));
  }
}

// Model Picker
const modelPickerController = setupModelPicker({
  getActiveLiveSessionId: () => activeLiveSessionId,
  isViewingActiveSession: () => viewingActiveSession,
  rpcCommand,
  flashStatusError,
  escapeHtml,
  setContextWindowSize(value) { contextWindowSize = value; },
  updateContextPill,
});

// Session tree view (modal opened from the header git-branch button, or the
// command palette). Selecting an entry moves the session leaf server-side;
// the conversation re-renders when the server broadcasts a fresh snapshot.
const treeViewController = setupTreeView({
  getActiveLiveSessionId: () => (viewingActiveSession && activeLiveSessionId ? activeLiveSessionId : null),
  isStreaming: () => state.isStreaming,
  setComposerText(text) {
    messageInput.value = text;
    // Trigger the textarea auto-resize handler.
    messageInput.dispatchEvent(new Event('input'));
    if (!isMobile()) messageInput.focus();
  },
  flashStatusError,
});

// ═══════════════════════════════════════
// Keyboard shortcuts
// ═══════════════════════════════════════

document.addEventListener('keydown', (e) => {
  if (isImeComposition(e)) return;
  // Escape — Abort streaming, or close sidebar on mobile
  if (e.key === 'Escape') {
    // Close palettes/panels first
    if (modelPickerController.closeIfOpen()) return;
    if (treeViewController.closeIfOpen()) return;
    if (!settingsPanel.classList.contains('hidden')) {
      closeSettings();
      return;
    }
    if (commandPaletteController.closeIfOpen()) return;

    if (viewingActiveSession && activeLiveSessionId && (state.isStreaming || sessionHasPendingWork(activeLiveSessionId))) {
      abortActiveSession();
    } else if (!sidebarEl.classList.contains('collapsed') && window.innerWidth <= 768) {
      toggleSidebar();
    }
  }

  // / — Focus message input (when not already in an input)
  if (e.key === '/' && !isInInput()) {
    e.preventDefault();
    messageInput.focus();
  }
});

function isInInput() {
  const tag = document.activeElement?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
}

// ═══════════════════════════════════════
// Sidebar
// ═══════════════════════════════════════

function isMobile() {
  return window.innerWidth <= 768;
}

function updateSidebarToggleIcon() {
  sidebarToggle.textContent = '☰';
}

function toggleSidebar() {
  sidebarEl.classList.toggle('collapsed');
  sidebarOverlay.classList.toggle('visible', !sidebarEl.classList.contains('collapsed') && isMobile());
  updateSidebarToggleIcon();
}

sidebarToggle.addEventListener('click', toggleSidebar);

sidebarOverlay.addEventListener('click', () => {
  sidebarEl.classList.add('collapsed');
  sidebarOverlay.classList.remove('visible');
  updateSidebarToggleIcon();
});



const newSessionBtn = document.getElementById('new-session-btn')!;
newSessionBtn.addEventListener('click', () => openNewLiveSessionModal());

refreshSessionsBtn.addEventListener('click', () => {
  if (isMobile()) {
    location.reload();
    return;
  }
  refreshSessionsBtn.classList.add('spinning');
  sidebar.loadSessions().then(() => {
    setTimeout(() => refreshSessionsBtn.classList.remove('spinning'), 600);
  });
});

// Swipe from left edge to open sidebar on mobile
(function initSwipeGesture() {
  let touchStartX = 0;
  let touchStartY = 0;
  let tracking = false;

  document.addEventListener('touchstart', (e) => {
    const touch = e.touches[0];
    // Only track swipes starting within 20px of left edge
    if (touch.clientX < 20 && isMobile() && sidebarEl.classList.contains('collapsed')) {
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      tracking = true;
    }
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    const touch = e.touches[0];
    const dx = touch.clientX - touchStartX;
    const dy = Math.abs(touch.clientY - touchStartY);
    // If vertical movement dominates, cancel
    if (dy > dx) {
      tracking = false;
    }
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStartX;
    if (dx > 60) {
      sidebarEl.classList.remove('collapsed');
      sidebarOverlay.classList.add('visible');
    }
  }, { passive: true });
})();

// Session search
sessionSearchInput.addEventListener('input', () => {
  sidebar.setSearchQuery(sessionSearchInput.value);
});

async function newSession() {
  sessionTotalCost = 0;
  lastInputTokens = 0;
  lastUsage = null;
  updateContextPill();
  await switchSession(null);
  sidebar.clearActive();
  if (isMobile()) {
    sidebarEl.classList.add('collapsed');
    sidebarOverlay.classList.remove('visible');
  }
  if (!isMobile()) messageInput.focus();
}

async function handleSessionSelect(session: SidebarSession | null, project: SidebarProject | null) {
  // A row built from a live tab selects that tab. It may have no file yet.
  if (session?.liveSessionId) {
    await selectLiveSession(session.liveSessionId);
    if (isMobile()) {
      sidebarEl.classList.add('collapsed');
      sidebarOverlay.classList.remove('visible');
    }
    return;
  }
  if (session) sidebar.setActive(session.filePath);
  sessionTotalCost = 0;
  lastInputTokens = 0;
  lastUsage = null;
  updateContextPill();
  if (session) await switchSession(session.filePath, session, project);

  // Close sidebar on mobile after selecting
  if (isMobile()) {
    sidebarEl.classList.add('collapsed');
    sidebarOverlay.classList.remove('visible');
  }
}

async function switchSession(sessionFile: string | null | undefined, session: SidebarSession | null = null, project: SidebarProject | null = null) {
  try {
    parkActiveView();
    // Clear any streaming state from previous session to prevent bleed
    currentStreamingElement = null;
    currentStreamingThinking = '';
    currentStreamingText = '';
    currentEventSeq = 0;
    loadingSnapshot = null;
    pendingAssistantError = null;
    retryStatusElement = null;
    dialogHandler.clearCurrentDialog();
    viewingActiveSession = false;
    
    state.reset();
    showTypingIndicator(false);
    updateUI();
    clearConversation();

    // Clicking a historical session resumes it as a live backend Tau tab.
    // selectLiveSession() will load the resumed tab snapshot with the same
    // historical entries after the backend has attached to the session file.
    if (sessionFile) {
      const live = liveSessions.find(s => s.sessionFile === sessionFile);
      if (live) {
        await selectLiveSession(live.id);
        return;
      }
      // No live tab yet — ask the server to resume this session.
      messageRenderer.renderSystemMessage('Resuming session…');
      try {
        const resumeBody: Record<string, unknown> = { filePath: sessionFile };
        if (project?.path) resumeBody.cwd = project.path;
        const res = await fetch('/api/live-sessions/resume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(resumeBody),
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          clearConversation();
          messageRenderer.renderError(data.error || 'Failed to resume session');
          viewingActiveSession = false;
          updateLiveSessionInputState();
          updateUI();
          return;
        }
        // If the server found an existing live tab (reused), just focus it.
        if (data.reused && data.session) {
          upsertLiveSession(data.session);
          await selectLiveSession(data.session.id);
          return;
        }
        upsertLiveSession(data.session);
        await selectLiveSession(data.session.id);
      } catch (e) {
        clearConversation();
        messageRenderer.renderError('Failed to resume session');
        viewingActiveSession = false;
        updateLiveSessionInputState();
        updateUI();
      }
      return;
    }

    messageRenderer.renderWelcome();
  } catch (error) {
    console.error('[App] Failed to switch session:', error);
    messageRenderer.renderError('Failed to switch session');
  }
}

// ═══════════════════════════════════════
// Live-session snapshot sync
// ═══════════════════════════════════════

/**
 * Replace the shown conversation with a snapshot. With `position`, the view
 * returns to that reading position instead of the bottom.
 */
function applyLiveSessionSnapshot(data: LiveSessionSnapshotData, requestedAtRevision?: number, position: ReadingPosition | null = null) {
  console.log('[LiveSession] Received state snapshot:', data.entries?.length, 'entries');
  const sessionId = data.sessionId || activeLiveSessionId;
  if (!sessionId || !liveSessions.some(session => session.id === sessionId)) return;
  const interactionRevision = interactionStates.get(sessionId)?.interactionRevision;
  const staleInteractions = interactionRevision !== undefined && data.interactionRevision !== undefined && data.interactionRevision < interactionRevision;
  const staleMetadata = staleInteractions || (requestedAtRevision !== undefined && requestedAtRevision !== (sessionStateRevisions.get(sessionId) || 0));
  if (data.pendingDialogs && typeof data.interactionRevision === 'number') {
    reconcileInteractionState({ sessionId, pendingDialogs: data.pendingDialogs, interactionRevision: data.interactionRevision });
  }
  if (sessionId !== activeLiveSessionId) return;
  hasReceivedInitialServerState = true;

  // A snapshot's count, stop status and streaming flag are a single view of
  // the past. Do not let an HTTP response overwrite newer WebSocket state.
  viewingActiveSession = true;
  if (!staleMetadata) {
    if (data.session) upsertLiveSession(data.session);
    activeLiveSessionFile = data.sessionFile || data.session?.sessionFile || null;
    sidebar.setActive(activeLiveSessionFile, sessionId);
    state.setStreaming(!!data.isStreaming);
    showTypingIndicator(!!data.isStreaming);
  }
  updateLiveSessionInputState();
  updateUI();
  syncSidebarOpenSessions();

  // Update model display — server is canonical, assign directly.
  if (!staleMetadata && data.model !== undefined) {
    if (data.model?.contextWindow) {
      contextWindowSize = Number(data.model.contextWindow) || 0;
    }
    modelPickerController.setModelState(data.model || '', data.thinkingLevel || 'off');
  } else if (!staleMetadata && data.thinkingLevel) {
    modelPickerController.setThinkingLevel(data.thinkingLevel || 'off');
  }

  // Clear and render message history. Reset streaming handles after the
  // snapshot arrives because live deltas may have created a streaming element
  // while the snapshot request was in flight; that element is about to be
  // removed from the DOM.
  currentStreamingElement = null;
  currentStreamingThinking = '';
  currentStreamingText = '';
  currentEventSeq = typeof data.eventSeq === 'number' ? data.eventSeq : 0;
  clearConversation();
  retryStatusElement = null;
  sessionTotalCost = 0;
  costFromStats = false;
  lastInputTokens = 0;
  contextTokensEstimated = false;
  lastUsage = null;

  const hasStreamingReply = !!(data.streamingReply && (data.streamingReply.thinking || data.streamingReply.text));
  if (data.entries && data.entries.length > 0) {
    const start = data.entriesStart || 0;
    const olderEntries = data.historyEpoch !== undefined ? start : 0;
    renderSessionHistory(data.entries, start,
      olderEntries > 0 ? { sessionId, epoch: data.historyEpoch!, end: olderEntries } : null,
      position && position.epoch === data.historyEpoch ? position : null);
  } else if (!hasStreamingReply) {
    messageRenderer.renderWelcome();
  }
  if (hasStreamingReply && data.streamingReply) {
    currentStreamingElement = messageRenderer.renderAssistantMessage({ content: '' }, true);
    currentStreamingThinking = data.streamingReply.thinking || '';
    currentStreamingText = data.streamingReply.text || '';
    if (currentStreamingThinking) messageRenderer.updateStreamingThinking(currentStreamingElement, currentStreamingThinking);
    if (currentStreamingText) messageRenderer.updateStreamingMessage(currentStreamingElement, currentStreamingText);
  }
  // A compaction still running when the tab is opened or reloaded. The tab's
  // metadata already holds the newest of the snapshot and live events.
  const runningCompaction = liveSessions.find(session => session.id === sessionId)?.compaction;
  if (runningCompaction) showRunningCompaction(runningCompaction.reason, runningCompaction.startedAt);
  activeViewReady = true;
  shownHistoryEpoch = data.historyEpoch;

  updateContextPill();
  // A snapshot means the session's entries/leaf may have moved (e.g. another
  // client ran navigate_tree) — refresh an open tree modal so it is not stale.
  treeViewController.notifyTreeChanged(data.sessionId || activeLiveSessionId);
  // A live session just loaded — fetch its authoritative stats from pi.
  void sessionStatsCard.refresh();
  processQueuedExtensionUIRequest();
}

// The sidebar lists the live tabs' sessions first, each with a green dot.
function syncSidebarOpenSessions() {
  sidebar.setOpenSessions(liveSessions.map(session => ({
    id: session.id,
    filePath: session.sessionFile || null,
    cwd: session.cwd || '',
    name: session.sessionName || null,
    openedAt: Date.parse(session.createdAt || '') || 0,
  })));
}

// Refresh live-session list for sidebar indicators if WS missed an update
async function pollInstances() {
  const requestedAtRevisions = new Map(sessionStateRevisions);
  try {
    const res = await fetch('/api/live-sessions');
    if (res.ok) {
      const data = await res.json();
      const wasActive = activeLiveSessionId;
      const sessions = (data.sessions || []).map((session: LiveSession) =>
        requestedAtRevisions.get(session.id) !== sessionStateRevisions.get(session.id)
          ? liveSessions.find(current => current.id === session.id) || session
          : session);
      setLiveSessions(sessions);
      const activeSession = wasActive ? liveSessions.find(s => s.id === wasActive) : null;
      if (wasActive && !activeSession) {
        handleLiveSessionClosed(wasActive);
      } else if (activeSession && viewingActiveSession) {
        state.setStreaming(!!activeSession.isStreaming);
        showTypingIndicator(!!activeSession.isStreaming);
        applyActiveSessionMetadata(activeSession);
        updateLiveSessionInputState();
        updateUI();
      }
    }
  } catch {}
}

// Poll every 10 seconds
setInterval(pollInstances, 10000);

// Enable/disable input based on whether we're viewing a live backend Tau tab
function updateLiveSessionInputState() {
  const inputArea = document.querySelector('.input-area');
  const hasLiveSession = viewingActiveSession && !!activeLiveSessionId;
  if (hasLiveSession) {
    messageInput.disabled = false;
    sendBtn.disabled = false;
    messageInput.placeholder = 'Message...';
    inputArea?.classList.remove('no-active-live-session');
  } else {
    messageInput.disabled = true;
    sendBtn.disabled = true;
    messageInput.placeholder = hasReceivedInitialServerState ? 'Create or select a Tau tab to chat' : 'Connecting...';
    inputArea?.classList.add('no-active-live-session');
  }
  document.getElementById('command-btn')!.disabled = !hasLiveSession;
  modelPickerController.setEnabled(hasLiveSession);
  treeViewController.setVisible(hasLiveSession);
}

// ═══════════════════════════════════════
// Session history rendering
// ═══════════════════════════════════════

// How many of the newest items are rendered synchronously before first paint;
// everything older is prepended above in idle-scheduled chunks.
const INITIAL_SYNC_ITEMS = 30;
// How many items, from a reading position on, cover the screen.
const LANDING_ITEMS = 12;
const HISTORY_CHUNK_ITEMS = 50;
// Opening a session downloads only its newest entries first, then older
// entries in pages, so the first paint does not wait for the whole history.
const SNAPSHOT_TAIL_ENTRIES = 80;
const HISTORY_PAGE_ENTRIES = 300;

// Browsers with native scroll anchoring (Chrome, Firefox) keep the viewport
// pinned to visible content when history is prepended above it; browsers
// without it (Safari) need manual scrollTop compensation per chunk.
const supportsScrollAnchoring =
  typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('overflow-anchor', 'auto');
messagesContainer.classList.toggle('native-scroll-anchoring', supportsScrollAnchoring);

// Generation token for the progressive history fill. Bumping it invalidates
// every scheduled chunk callback, so switching sessions (or re-applying a
// snapshot) mid-fill cannot interleave stale chunks into the new conversation.
let historyRenderToken = 0;

// Older history items still waiting to be rendered above the shown ones.
// Items render from the end of `items`, newest first. `older` describes the
// entries not downloaded yet, when the history arrived newest part first.
type OlderHistory = {
  sessionId: string;
  epoch: number;
  /** Older entries end here; nothing is left to download at 0. */
  end: number;
  /** The downloaded entries, from `end` to where the snapshot ended. */
  entries: SessionHistoryEntry[];
  /** How many items the downloaded entries make. */
  itemCount: number;
  /** The cost of the downloaded replies. */
  cost: number;
};
type HistoryFill = { items: HistoryItem[]; topAnchor: ChildNode | null; older: OlderHistory | null };
let historyFill: HistoryFill | null = null;

function cancelHistoryRender() {
  historyRenderToken++;
  historyFill = null;
}

// Whether the shown conversation is complete enough to keep when the user
// switches tabs: a snapshot was applied, and no reload is in flight.
let activeViewReady = false;

// The history that the shown conversation's entry indexes belong to. Unset
// while no conversation built from a snapshot is shown.
let shownHistoryEpoch: number | undefined;
// Ends the hold on a reading position, while one is in progress.
let endPositionHold: (() => void) | null = null;

/**
 * Remember where the reader is in the shown tab, so the view can return
 * there after the conversation is built again. A reader at the bottom has no
 * position to return to: they get the newest content.
 */
function saveReadingPosition() {
  if (!viewingActiveSession || !activeLiveSessionId || shownHistoryEpoch === undefined || endPositionHold) return;
  savePosition(activeLiveSessionId, bottomFollower.following ? null : readPosition(messagesContainer, shownHistoryEpoch));
}

let savePositionTimer: ReturnType<typeof setTimeout> | undefined;
messagesContainer.addEventListener('scroll', () => {
  clearTimeout(savePositionTimer);
  savePositionTimer = setTimeout(saveReadingPosition, 150);
}, { passive: true });
// A phone can stop the page at any moment after it is hidden.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveReadingPosition();
});
window.addEventListener('pagehide', saveReadingPosition);

// Tear down the conversation view as one unit. Clearing the tool-card map
// alongside the DOM matters: a stale map would hand out detached cards to
// later toolCallId lookups (expand/collapse, live tool results).
function clearConversation() {
  endPositionHold?.();
  shownHistoryEpoch = undefined;
  cancelHistoryRender();
  resetCompactionRow();
  messageRenderer.clear();
  toolCardRenderer.clear();
  bottomFollower.setFollowing(true);
  state.toolExecutions.clear();
  activeViewReady = false;
}

function renderHistoryItem(item: HistoryItem, target: ParentNode) {
  const before = target.lastElementChild;
  renderHistoryItemContent(item, target);
  // A reading position names the entry its element came from.
  for (let added = before ? before.nextElementSibling : target.firstElementChild; added; added = added.nextElementSibling) {
    (added as HTMLElement).dataset.entry = String(item.entry);
  }
}

function renderHistoryItemContent(item: HistoryItem, target: ParentNode) {
  if (item.kind === 'user') {
    messageRenderer.renderUserMessage({ content: item.content, images: item.images }, true, target);
  } else if (item.kind === 'assistant') {
    messageRenderer.renderAssistantMessage({ content: item.content, usage: item.usage, error: item.error }, false, true, target);
  } else if (item.kind === 'compaction') {
    target.appendChild(renderCompactionRow({
      status: 'done', summary: item.summary, tokensBefore: item.tokensBefore, estimatedTokensAfter: item.estimatedTokensAfter,
    }));
  } else {
    toolCardRenderer.createHistoryCard(
      {
        toolCallId: item.toolCallId, toolName: item.toolName, args: item.args,
        status: item.result !== undefined ? (item.isError ? 'error' : 'complete') : 'pending',
      },
      target
    );
    if (item.result !== undefined || item.isError) {
      toolCardRenderer.addHistoryResult(item.toolCallId, item.result ?? { content: [] }, !!item.isError);
    }
  }
}

/**
 * Build the conversation from `entries`, which begin at `start` in the
 * session's history. The view ends at the bottom, or at `position` when its
 * entry is among them.
 */
function renderSessionHistory(
  entries: SessionHistoryEntry[],
  start: number,
  older: Pick<OlderHistory, 'sessionId' | 'epoch' | 'end'> | null,
  position: ReadingPosition | null,
) {
  const { items, totalCost, lastInputTokens: builtInputTokens, contextTokensEstimated: builtEstimated, lastUsage: builtUsage } = buildHistoryItems(entries, start);
  console.log(`[History] Rendering ${items.length} items from ${entries.length} entries`);
  rememberHistoryToolCalls(items);

  // Stats come from the pure pre-pass so the context pill is correct
  // immediately, even though the DOM fills in newest-first below.
  sessionTotalCost = totalCost;
  lastInputTokens = builtInputTokens;
  contextTokensEstimated = builtEstimated;
  lastUsage = builtUsage;
  updateContextPill();
  fetchContextWindow();

  // Render the newest items synchronously so the first paint shows what the
  // user actually looks at: the bottom of the conversation, or everything
  // from the reading position on.
  let cursor = Math.max(0, items.length - INITIAL_SYNC_ITEMS);
  const positionItem = position ? items.findIndex(item => item.entry === position.entry) : -1;
  if (positionItem >= 0) cursor = Math.min(cursor, positionItem);
  const tail = document.createDocumentFragment();
  for (const item of items.slice(cursor)) renderHistoryItem(item, tail);
  // Captured before insertion: after appendChild the fragment is empty.
  const topAnchor: ChildNode | null = tail.firstChild;
  messagesContainer.appendChild(tail);

  const positionElement = position && positionItem >= 0 ? findPositionElement(messagesContainer, position) : null;
  if (position && positionElement) {
    // Lay out the items the view lands on at their real height at once. At
    // their estimated height the position is past the end of the page, and
    // the first paint would show another place.
    const landing: HTMLElement[] = [];
    for (let item: Element | null = positionElement; item && landing.length < LANDING_ITEMS; item = item.nextElementSibling) {
      landing.push(item as HTMLElement);
    }
    for (const item of landing) item.style.contentVisibility = 'visible';
    bottomFollower.hold();
    endPositionHold = holdPosition(messagesContainer, positionElement, position.offset, () => {
      endPositionHold = null;
      for (const item of landing) item.style.contentVisibility = '';
      bottomFollower.release();
    });
  } else {
    // Jump to bottom instantly (no smooth scroll animation)
    messagesContainer.style.scrollBehavior = 'auto';
    requestAnimationFrame(() => {
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      // Restore smooth scrolling after a frame
      requestAnimationFrame(() => {
        messagesContainer.style.scrollBehavior = '';
      });
    });
  }

  if (cursor === 0 && !older) return;
  const fill: HistoryFill = {
    items: items.slice(0, cursor),
    topAnchor,
    older: older && { ...older, entries, itemCount: items.length, cost: totalCost },
  };
  continueHistoryFill(fill);
  if (fill.older) void loadOlderHistory(fill, fill.older);
}

// Live events can name a tool call whose card is not rendered yet, so every
// history tool call is known before its card exists.
function rememberHistoryToolCalls(items: HistoryItem[]) {
  for (const item of items) {
    if (item.kind === 'toolCall') {
      toolCardRenderer.rememberRoot({
        toolCallId: item.toolCallId, toolName: item.toolName, args: item.args,
        status: item.result !== undefined ? (item.isError ? 'error' : 'complete') : 'pending',
      });
    }
  }
}

/** Whether a fill still belongs to the shown conversation or a kept view. */
function historyFillInUse(fill: HistoryFill) {
  return historyFill === fill || [...parkedViews.values()].some(view => view.fill === fill);
}

/**
 * Download the older history page by page, newest first, and queue its items
 * above the ones already shown. It keeps going while the tab is hidden, so
 * its kept view is complete when shown again.
 */
async function loadOlderHistory(fill: HistoryFill, older: OlderHistory) {
  while (older.end > 0 && fill.older === older && historyFillInUse(fill)) {
    let page: { entries?: SessionHistoryEntry[]; start?: number };
    try {
      const params = new URLSearchParams({ end: String(older.end), limit: String(HISTORY_PAGE_ENTRIES), epoch: String(older.epoch) });
      const res = await fetch(`/api/live-sessions/${encodeURIComponent(older.sessionId)}/entries?${params}`);
      // The history was replaced, and the server sends a new snapshot for it.
      if (res.status === 409) {
        fill.older = null;
        return;
      }
      page = await res.json();
      if (!res.ok || !Array.isArray(page.entries) || typeof page.start !== 'number') throw new Error();
    } catch {
      fill.older = null;
      if (historyFillInUse(fill)) showOlderHistoryError(fill);
      return;
    }
    if (fill.older !== older || !historyFillInUse(fill)) return;

    // Building items from all downloaded entries keeps each reply's error
    // state right when it depends on a later retry in the same turn.
    const entries = page.entries.concat(older.entries);
    const built = buildHistoryItems(entries, page.start);
    const added = built.items.slice(0, built.items.length - older.itemCount);
    const addedCost = built.totalCost - older.cost;
    older.entries = entries;
    older.itemCount = built.items.length;
    older.cost = built.totalCost;
    older.end = page.start;
    if (older.end === 0) fill.older = null;
    fill.items = added.concat(fill.items);
    if (historyFill === fill) rememberHistoryToolCalls(added);
    addOlderHistoryTotals(fill, addedCost, built);
    if (historyFill === fill) continueHistoryFill(fill);
  }
}

// Older replies add to the session cost. When the newest part of the
// history had no usage, the older part tells how full the context is.
function addOlderHistoryTotals(fill: HistoryFill, addedCost: number, built: ReturnType<typeof buildHistoryItems>) {
  if (historyFill === fill) {
    if (!costFromStats) sessionTotalCost += addedCost;
    if (!lastUsage && lastInputTokens === 0) {
      lastInputTokens = built.lastInputTokens;
      contextTokensEstimated = built.contextTokensEstimated;
      lastUsage = built.lastUsage;
    }
    updateContextPill();
    return;
  }
  const view = [...parkedViews.values()].find(view => view.fill === fill);
  if (!view) return;
  if (!view.costFromStats) view.totalCost += addedCost;
  if (!view.usage && view.inputTokens === 0) {
    view.inputTokens = built.lastInputTokens;
    view.tokensEstimated = built.contextTokensEstimated;
    view.usage = built.lastUsage;
  }
}

function showOlderHistoryError(fill: HistoryFill) {
  const note = document.createElement('div');
  note.className = 'system-message';
  note.textContent = 'Could not load older messages. Select the tab again to retry.';
  if (fill.topAnchor?.parentNode) fill.topAnchor.parentNode.insertBefore(note, fill.topAnchor);
  fill.topAnchor = note;
}

// Fill in older history above the shown items during idle time. Live
// streaming messages keep appending at the container's end, below them, so
// the two never interleave.
function continueHistoryFill(fill: HistoryFill) {
  const token = ++historyRenderToken;
  historyFill = fill;

  const scheduleChunk = (fn: () => void) =>
    typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 16);

  const renderOlderChunk = () => {
    if (token !== historyRenderToken) return;
    if (fill.topAnchor && !fill.topAnchor.isConnected) return;
    if (fill.items.length === 0) {
      if (!fill.older) historyFill = null;
      return;
    }

    const start = Math.max(0, fill.items.length - HISTORY_CHUNK_ITEMS);
    const chunk = document.createDocumentFragment();
    for (const item of fill.items.slice(start)) renderHistoryItem(item, chunk);
    fill.items.length = start;
    const newTop: ChildNode | null = chunk.firstChild;

    if (supportsScrollAnchoring) {
      // Native scroll anchoring keeps the reading position fixed when content
      // is inserted above the viewport — including the deferred size
      // refinements content-visibility applies after insertion, which a
      // one-shot manual compensation cannot track.
      messagesContainer.insertBefore(chunk, fill.topAnchor ?? messagesContainer.firstChild);
    } else {
      // Fallback (Safari): compensate scrollTop for the added height in the
      // same task, so nothing paints in between. scroll-behavior must be
      // forced instant for the assignment — the container's CSS smooth
      // behavior would animate it and lag behind the chunks.
      const prevBehavior = messagesContainer.style.scrollBehavior;
      messagesContainer.style.scrollBehavior = 'auto';
      const prevHeight = messagesContainer.scrollHeight;
      const prevTop = messagesContainer.scrollTop;
      messagesContainer.insertBefore(chunk, fill.topAnchor ?? messagesContainer.firstChild);
      messagesContainer.scrollTop = prevTop + (messagesContainer.scrollHeight - prevHeight);
      messagesContainer.style.scrollBehavior = prevBehavior;
    }

    if (newTop) fill.topAnchor = newTop;
    if (fill.items.length > 0) scheduleChunk(renderOlderChunk);
    else if (!fill.older) historyFill = null;
  };

  scheduleChunk(renderOlderChunk);
}

// ═══════════════════════════════════════
// Kept views of hidden tabs
// ═══════════════════════════════════════

// A tab's built conversation, kept while another tab is shown, so switching
// back does not download and rebuild it. Events for the hidden tab are kept
// too and replayed on return, which brings the view up to date.
type ParkedView = {
  nodes: DocumentFragment;
  scrollTop: number;
  following: boolean;
  toolCards: ToolCardState;
  toolExecutions: Map<string, Record<string, unknown>>;
  streamingElement: HTMLElement | null;
  streamingText: string;
  streamingThinking: string;
  eventSeq: number;
  historyEpoch: number | undefined;
  pendingAssistantError: PendingAssistantError | null;
  retryStatusElement: HTMLElement | null;
  compactionRow: CompactionRowRef | null;
  fill: HistoryFill | null;
  totalCost: number;
  costFromStats: boolean;
  inputTokens: number;
  tokensEstimated: boolean;
  usage: UsageRecord | null;
  contextWindow: number;
  lastSentMessage: string | null;
  isStreaming: boolean;
  events: AppEvent[];
  /** Where each tool's latest output update sits in `events`. */
  updateIndexes: Map<string, number>;
};

// Each kept view holds a whole conversation in memory. The least recently
// shown views are dropped first and rebuilt from the server when needed.
const MAX_PARKED_VIEWS = 4;
// A tab that stays hidden through a lot of activity is rebuilt instead of
// replaying everything it missed.
const MAX_PARKED_EVENTS = 5000;
const parkedViews = new Map<string, ParkedView>();

/** Move the shown conversation out of the page and keep it for its tab. */
function parkActiveView() {
  if (wsClient.ws?.readyState !== WebSocket.OPEN || !activeViewReady || !viewingActiveSession || !activeLiveSessionId) return;
  const sessionId = activeLiveSessionId;
  // The kept view can be dropped before its tab is shown again.
  saveReadingPosition();
  const fill = historyFill;
  cancelHistoryRender();
  const view: ParkedView = {
    nodes: document.createDocumentFragment(),
    scrollTop: messagesContainer.scrollTop,
    following: bottomFollower.following,
    toolCards: toolCardRenderer.takeState(),
    toolExecutions: state.toolExecutions,
    streamingElement: currentStreamingElement,
    streamingText: currentStreamingText,
    streamingThinking: currentStreamingThinking,
    eventSeq: currentEventSeq,
    historyEpoch: shownHistoryEpoch,
    pendingAssistantError,
    retryStatusElement,
    compactionRow,
    fill,
    totalCost: sessionTotalCost,
    costFromStats,
    inputTokens: lastInputTokens,
    tokensEstimated: contextTokensEstimated,
    usage: lastUsage,
    contextWindow: contextWindowSize,
    lastSentMessage,
    isStreaming: state.isStreaming,
    events: [],
    updateIndexes: new Map(),
  };
  view.nodes.append(...messagesContainer.childNodes);
  state.toolExecutions = new Map();
  stopCompactionElapsedTimer();
  compactionRow = null;
  currentStreamingElement = null;
  currentStreamingText = '';
  currentStreamingThinking = '';
  currentEventSeq = 0;
  pendingAssistantError = null;
  retryStatusElement = null;
  activeViewReady = false;
  parkedViews.delete(sessionId);
  parkedViews.set(sessionId, view);
  while (parkedViews.size > MAX_PARKED_VIEWS) parkedViews.delete(parkedViews.keys().next().value!);
}

/** Put a kept view back in the page and replay what its tab missed. */
function restoreParkedView(sessionId: string, view: ParkedView, session: LiveSession) {
  clearConversation();
  messagesContainer.appendChild(view.nodes);
  toolCardRenderer.restoreState(view.toolCards);
  state.toolExecutions = view.toolExecutions;
  currentStreamingElement = view.streamingElement;
  currentStreamingText = view.streamingText;
  currentStreamingThinking = view.streamingThinking;
  currentEventSeq = view.eventSeq;
  shownHistoryEpoch = view.historyEpoch;
  pendingAssistantError = view.pendingAssistantError;
  retryStatusElement = view.retryStatusElement;
  sessionTotalCost = view.totalCost;
  costFromStats = view.costFromStats;
  lastInputTokens = view.inputTokens;
  contextTokensEstimated = view.tokensEstimated;
  lastUsage = view.usage;
  contextWindowSize = view.contextWindow;
  lastSentMessage = view.lastSentMessage;
  if (view.compactionRow) {
    compactionRow = view.compactionRow;
    startCompactionElapsedTimer();
  }
  activeViewReady = true;

  messagesContainer.style.scrollBehavior = 'auto';
  messagesContainer.scrollTop = view.following ? messagesContainer.scrollHeight : view.scrollTop;
  messagesContainer.style.scrollBehavior = '';
  bottomFollower.setFollowing(view.following);

  applyingMissedEvents = true;
  try {
    state.setStreaming(view.isStreaming);
    for (const event of view.events) handleRPCEvent(event, sessionId);
    // The tab's metadata is newer than the events received while it was hidden.
    state.setStreaming(!!session.isStreaming);
    showTypingIndicator(!!session.isStreaming);
  } finally {
    applyingMissedEvents = false;
  }
  if (view.fill) continueHistoryFill(view.fill);

  updateContextPill();
  fetchContextWindow();
  void sessionStatsCard.refresh();
  updateUI();
}

/**
 * Keep an event for a hidden tab's view. Streaming text is merged into one
 * event, and only the newest output of each running tool is kept, so a busy
 * hidden tab replays a short list.
 */
function bufferParkedEvent(sessionId: string, event: AppEvent) {
  const view = parkedViews.get(sessionId);
  if (!view) return;
  // These do not change the conversation. Dialogs and notifications reach a
  // hidden tab through other paths.
  if (event.type === 'extension_ui_request' || event.type === 'extension_error' || event.type === 'session_name') return;
  if (typeof event.eventSeq === 'number' && event.eventSeq <= view.eventSeq) return;
  const events = view.events;
  if (event.type === 'message_update') {
    const update = event.assistantMessageEvent;
    // Other updates describe tool calls, which message_end repeats in full.
    if (update?.type !== 'text_delta' && update?.type !== 'thinking_delta') return;
    const last = events[events.length - 1];
    if (last?.type === 'message_update' && last.assistantMessageEvent?.type === update.type) {
      events[events.length - 1] = {
        ...last,
        ...(typeof event.eventSeq === 'number' ? { eventSeq: event.eventSeq } : {}),
        assistantMessageEvent: { ...last.assistantMessageEvent, delta: (last.assistantMessageEvent.delta || '') + (update.delta || '') },
      };
      return;
    }
  } else if (event.type === 'tool_execution_update' && event.toolCallId) {
    const key = `${event.parentToolCallId ?? ''}\u001f${event.toolCallId}`;
    const index = view.updateIndexes.get(key);
    if (index !== undefined) {
      events[index] = event;
      return;
    }
    view.updateIndexes.set(key, events.length);
  }
  events.push(event);
  if (events.length > MAX_PARKED_EVENTS) parkedViews.delete(sessionId);
}

// ═══════════════════════════════════════
// UI helpers
// ═══════════════════════════════════════

function showTypingIndicator(show: boolean) {
  typingIndicator.classList.toggle('hidden', !show);
}

// The single header pill: shows context usage %, falling back to raw tokens
// (no context window info yet) or session cost (no context data yet).
// Clicking it opens the session stats card.
function updateContextPill() {
  // After a compaction the count is Pi's estimate until the next reply.
  const approx = contextTokensEstimated ? '~' : '';
  const estimateNote = contextTokensEstimated ? ' (estimated after compaction)' : '';
  if (lastInputTokens > 0 && contextWindowSize > 0) {
    const pct = Math.round((lastInputTokens / contextWindowSize) * 100);
    contextPillEl.textContent = `${approx}${pct === 0 ? '<1' : pct}%`;
    contextPillEl.classList.add('visible');
    contextPillEl.classList.remove('warning', 'critical');
    if (pct >= 80) {
      contextPillEl.classList.add('critical');
    } else if (pct >= 60) {
      contextPillEl.classList.add('warning');
    }
    contextPillEl.title = `Context: ${approx}${(lastInputTokens / 1000).toFixed(1)}k / ${(contextWindowSize / 1000).toFixed(0)}k tokens${estimateNote} — click for session stats`;
    const activeCompacting = !!activeLiveSessionId && isCompacting(activeLiveSessionId);
    if (pct >= 80 && viewingActiveSession && !activeCompacting) {
      showCompactButton();
    } else {
      hideCompactButton();
    }
  } else if (lastInputTokens > 0) {
    // No context window info yet, just show raw tokens
    contextPillEl.textContent = `${approx}${(lastInputTokens / 1000).toFixed(1)}k`;
    contextPillEl.classList.add('visible');
    contextPillEl.classList.remove('warning', 'critical');
    contextPillEl.title = `Context tokens${estimateNote} — click for session stats`;
  } else if (sessionTotalCost > 0) {
    // No context data yet — show the session cost as a fallback.
    contextPillEl.textContent = `$${sessionTotalCost.toFixed(3)} (sub)`;
    contextPillEl.classList.add('visible');
    contextPillEl.classList.remove('warning', 'critical');
    contextPillEl.title = 'Session cost — click for session stats';
  } else {
    contextPillEl.classList.remove('visible', 'warning', 'critical');
  }
}

function showCompactButton() {
  if (document.getElementById('compact-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'compact-btn';
  btn.className = 'compact-btn';
  btn.textContent = 'Compact';
  btn.title = 'Context is over 80% — compact to save tokens';
  btn.addEventListener('click', () => { requestCompaction(); });
  // Insert next to the context pill in the header
  const pillParent = contextPillEl.parentElement;
  if (pillParent) pillParent.insertBefore(btn, contextPillEl.nextSibling);
}

function hideCompactButton() {
  const btn = document.getElementById('compact-btn');
  if (btn) btn.remove();
}

async function fetchContextWindow() {
  // Delegate to fetchModelInfo which also updates the model button
  await modelPickerController.fetchModelInfo();
}

let tailscaleUrl = '';

function updateConnectionStatus(status: string) {
  statusIndicator.className = `status-indicator ${status}`;

  if (status === 'connected') {
    statusText.textContent = currentStatusText();
    statusText.title = tailscaleUrl || '';
    // Fetch tailscale info on first connect
    if (!tailscaleUrl) {
      fetch('/api/health').then(r => r.json()).then(data => {
        if (data.tailscaleUrl) {
          tailscaleUrl = data.tailscaleUrl;
          statusText.textContent = currentStatusText();
          statusText.title = tailscaleUrl;
        }
      }).catch(() => {});
    }
  } else if (status === 'disconnected') {
    statusText.textContent = 'Disconnected';
  }
}

function currentStatusText() {
  if (wsClient.ws?.readyState !== WebSocket.OPEN) return 'Disconnected';
  if (viewingActiveSession && activeLiveSessionId) {
    const stopping = abortState(activeLiveSessionId);
    if (stopping === 'stopping') return 'Stopping…';
    if (stopping === 'timed_out') return 'Stop timed out — completion not confirmed';
    if (stopping === 'failed') return 'Stop failed — completion not confirmed';
    if (pendingInteractionCount(activeLiveSessionId)) return 'Waiting for approval';
    if (isCompacting(activeLiveSessionId)) return 'Compacting…';
    if (state.isStreaming) return 'Working...';
  }
  return tailscaleUrl ? 'Connected • TS' : 'Connected';
}

function updateUI() {
  const hasLiveSession = !!activeLiveSessionId && viewingActiveSession;
  const isStreaming = state.isStreaming && hasLiveSession;
  const hasPendingInteraction = hasLiveSession && pendingInteractionCount(activeLiveSessionId!) > 0;
  const stopping = hasLiveSession && abortState(activeLiveSessionId!) === 'stopping';
  const compacting = hasLiveSession && isCompacting(activeLiveSessionId!);
  abortBtn.disabled = !!stopping;
  abortBtn.title = stopping ? 'Stopping…' : 'Abort';
  abortBtn.setAttribute('aria-label', stopping ? 'Stopping…' : 'Abort');

  // Don't clobber an active red-dot error flash: it owns both the indicator
  // class and statusText for its full 3 s. The flash's restore callback
  // re-derives the current connection/streaming state, so skipping here is
  // safe. Other UI updates below (input enabling, abort button, etc.) still
  // run normally.
  if (statusFlashTimer === null) {
    restoreStatusIndicator();
    statusText.textContent = currentStatusText();
  }

  messageInput.disabled = !hasLiveSession;
  sendBtn.disabled = !hasLiveSession;

  if (isStreaming || hasPendingInteraction || stopping || compacting) {
    abortBtn.classList.remove('hidden');
    sendBtn.classList.add('hidden');
  } else {
    abortBtn.classList.add('hidden');
    sendBtn.classList.remove('hidden');
  }
  if (hasLiveSession && !isStreaming) flushQueue();
}

// ═══════════════════════════════════════
// WebSocket session switch handler
// ═══════════════════════════════════════

wsClient.addEventListener('sessionSwitch', () => {
  console.log('[App] Session switched');
});

// ═══════════════════════════════════════
// Theme / Settings
// ═══════════════════════════════════════



const settingsBtn = document.getElementById('settings-btn')!;
const settingsPanel = document.getElementById('settings-panel')!;
const settingsOverlay = document.getElementById('settings-overlay')!;
const settingsClose = document.getElementById('settings-close')!;
const themeGrid = document.getElementById('theme-grid')!;


const toggleAutoCompact = document.getElementById('toggle-auto-compact')!;
const btnThinkingLevel = document.getElementById('btn-thinking-level')!;
const toggleShowThinking = document.getElementById('toggle-show-thinking')!;


function buildThemeGrid() {
  themeGrid.innerHTML = '';
  const current = getCurrentTheme();

  for (const [id, theme] of Object.entries(themes)) {
    const btn = document.createElement('button');
    btn.className = `theme-swatch${current === id ? ' active' : ''}`;
    const dots = (theme.colors || []).map(c => 
      `<span class="swatch-dot" style="background:${c}"></span>`
    ).join('');
    btn.innerHTML = `<span class="swatch-colors">${dots}</span>`;
    btn.addEventListener('click', () => {
      applyTheme(id);
      themeGrid.querySelectorAll('.theme-swatch').forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
    });
    themeGrid.appendChild(btn);
  }
}

async function openSettings() {
  buildThemeGrid();
  settingsPanel.classList.remove('hidden');
  settingsOverlay.classList.remove('hidden');

  // Fetch current state for toggles. Ask Pi directly so the auto-compaction
  // toggle shows the value the viewed tab's Pi process really uses.
  try {
    const resp = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'get_state', sessionId: activeLiveSessionId, refresh: true }),
    });
    const data = await resp.json();
    if (data.success && data.data) {
      const s = data.data;
      if (typeof s.autoCompactionEnabled === 'boolean') {
        toggleAutoCompact.className = `settings-toggle${s.autoCompactionEnabled ? ' on' : ''}`;
      }
      // Thinking level
      btnThinkingLevel.textContent = s.thinkingLevel || 'off';
      modelPickerController.setThinkingLevel(s.thinkingLevel || 'off');
      // Session name is managed by Pi session history; no editable field in Tau settings.
    }
  } catch (e) {
    // Silent
  }

  // Fetch auth state
  try {
    const authData = await rpcCommand({ type: 'get_auth' });
    if (authData?.success && authData.data?.configured) {
      authSection.style.display = '';
      toggleAuth.className = `settings-toggle${authData.data.enabled ? ' on' : ''}`;
    } else {
      authSection.style.display = 'none';
    }
  } catch {
    authSection.style.display = 'none';
  }
}

function closeSettings() {
  settingsPanel.classList.add('hidden');
  settingsOverlay.classList.add('hidden');
}

settingsBtn.addEventListener('click', openSettings);
settingsClose.addEventListener('click', closeSettings);
settingsOverlay.addEventListener('click', closeSettings);

// Auto-compaction toggle
// Pi saves this setting to the user's Pi settings file, so it applies to every
// Pi session, including the terminal UI.
toggleAutoCompact.addEventListener('click', async () => {
  const isOn = toggleAutoCompact.classList.contains('on');
  toggleAutoCompact.className = `settings-toggle${isOn ? '' : ' on'}`;
  const data = await rpcCommand({ type: 'set_auto_compaction', enabled: !isOn });
  if (!data?.success) toggleAutoCompact.className = `settings-toggle${isOn ? ' on' : ''}`;
});

// Thinking level cycle (settings panel button)
btnThinkingLevel.addEventListener('click', async () => {
  const data = await rpcCommand({ type: 'cycle_thinking_level' });
  if (data?.success && data.data?.level) {
    btnThinkingLevel.textContent = data.data.level;
    modelPickerController.setThinkingLevel(data.data.level);
  }
});

// Show thinking toggle (local pref)
const showThinking = localStorage.getItem('tau-show-thinking') !== 'false';
toggleShowThinking.className = `settings-toggle${showThinking ? ' on' : ''}`;
if (!showThinking) document.body.classList.add('hide-thinking');

toggleShowThinking.addEventListener('click', () => {
  const isOn = toggleShowThinking.classList.contains('on');
  toggleShowThinking.className = `settings-toggle${isOn ? '' : ' on'}`;
  document.body.classList.toggle('hide-thinking', isOn);
  localStorage.setItem('tau-show-thinking', String(!isOn));
});

// Auth toggle
const toggleAuth = document.getElementById('toggle-auth')!;
const authSection = document.getElementById('settings-auth-section')!;

toggleAuth.addEventListener('click', async () => {
  const isOn = toggleAuth.classList.contains('on');
  const data = await rpcCommand({ type: 'set_auth', enabled: !isOn });
  if (data?.success) {
    toggleAuth.className = `settings-toggle${!isOn ? ' on' : ''}`;
  }
});





// Restore saved theme
const savedTheme = getCurrentTheme();
applyTheme(savedTheme);

// ═══════════════════════════════════════
// Session stats card (opened from the context pill)
// ═══════════════════════════════════════

// Fetch authoritative session stats from pi's get_session_stats RPC. Uses a
// plain fetch (not rpcCommand) so it never flashes status-bar messages.
// Resolves null when there is no live session or the fetch fails; a stale
// response for a session we already switched away from is discarded, and any
// authoritative numbers are synced into the pill's local state.
async function fetchSessionStats(): Promise<SessionStats | null> {
  if (!viewingActiveSession || !activeLiveSessionId) return null;
  const requestSessionId = activeLiveSessionId;
  try {
    const resp = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'get_session_stats', sessionId: requestSessionId }),
    });
    const data = await resp.json();
    if (!data?.success || !data.data) return null;
    if (activeLiveSessionId !== requestSessionId || !viewingActiveSession) return null;
    const stats = data.data as SessionStats;

    // Sync authoritative numbers into the locally-tracked pill state so the
    // pill never drifts from what pi reports. contextUsage (and its fields)
    // may be null right after compaction — keep the last known values then.
    if (typeof stats.cost === 'number') {
      sessionTotalCost = stats.cost;
      costFromStats = true;
    }
    const cu = stats.contextUsage;
    if (cu && typeof cu.contextWindow === 'number' && cu.contextWindow > 0) {
      contextWindowSize = cu.contextWindow;
    }
    if (cu && typeof cu.tokens === 'number') {
      lastInputTokens = cu.tokens;
      contextTokensEstimated = false;
    }
    updateContextPill();
    return stats;
  } catch {
    return null;
  }
}

const sessionStatsCard = setupSessionStatsCard({
  pillEl: contextPillEl,
  cardEl: document.getElementById('session-stats-card')!,
  fetchStats: fetchSessionStats,
  getFallback: () => ({
    usage: lastUsage,
    cost: sessionTotalCost,
    contextTokens: lastInputTokens,
    contextWindow: contextWindowSize,
  }),
});

// Voice Input
setupVoiceInput(document.getElementById('mic-btn')!, messageInput);

// ═══════════════════════════════════════
// Initialize
// ═══════════════════════════════════════

// On mobile, start with the sidebar collapsed. The context pill stays in the
// header on all screen sizes.
if (isMobile()) {
  sidebarEl.classList.add('collapsed');
}

wsClient.connect();
messageRenderer.renderWelcome();
updateLiveSessionInputState();
void sidebar.loadSessions();
launcherPanel.init();

// Register service worker for PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// Dismiss mobile splash screen
const splash = document.getElementById('mobile-splash');
if (splash) {
  requestAnimationFrame(() => {
    splash.classList.add('hidden');
    setTimeout(() => splash.remove(), 300);
  });
}

console.log('🚀 Tau initialized');
