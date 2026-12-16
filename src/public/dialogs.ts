/**
 * Dialogs - Extension requests shown as cards at the end of the conversation
 */

import type { BottomFollower } from './bottom-follow.js';
import { isImeComposition } from './keyboard.js';

export type DialogRequest = {
  id?: string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  createdAt?: number;
  expiresAt?: number;
  sessionId?: string;
  method?: string;
  [key: string]: unknown;
};

type Transport = { send(data: unknown): void | Promise<void> };

type DialogMethod = 'confirm' | 'select' | 'input' | 'editor';

const DEFAULT_TITLES: Record<DialogMethod, string> = {
  confirm: 'Confirm',
  select: 'Select an option',
  input: 'Input',
  editor: 'Editor',
};

// An input or editor card takes focus when this browser answered another card
// this recently, as when a choice leads to a follow-up question. A request
// that arrives on its own does not take focus, so it does not open the
// keyboard on a phone.
const FOLLOW_UP_FOCUS_MS = 5000;

// Space between a card's stuck buttons and the composer that covers the
// bottom of the conversation.
const STICKY_GAP_PX = 8;

type Card = {
  id: string;
  sessionId: string | null;
  request: DialogRequest;
  element: HTMLElement;
  /** The buttons, which stay in view above the composer. */
  footer: HTMLElement;
  /** The text field of an input or editor card. */
  field?: HTMLInputElement | HTMLTextAreaElement;
  timer?: ReturnType<typeof setTimeout>;
  /** The answer this browser is sending or has sent, as shown in the summary. */
  answer?: string;
  /** The one-line summary that replaced the card after the server resolved it. */
  summary?: HTMLElement;
};

/**
 * Shows the pending confirm, select, input and editor requests of the shown
 * tab as cards at the end of its conversation, so the reader can scroll the
 * conversation while deciding.
 *
 * The server's list of pending requests is the only source of truth. A card
 * goes away only when that list no longer has its request. When this browser
 * answered it, the card leaves a one-line summary in the conversation; this
 * summary exists only on this page. A request resolved any other way, such as
 * in another browser, by a timeout, or by Abort, just disappears.
 */
export class DialogCards {
  /** Called whenever the shown tab gains its first pending card or loses its last one. */
  onPendingChange: ((pending: boolean) => void) | null = null;

  private container: HTMLElement;
  private root: HTMLElement;
  private jumpBar: HTMLButtonElement;
  private inputArea: HTMLElement;
  private follower: BottomFollower;
  private transport: Transport;
  private sessionId: string | null = null;
  private cards = new Map<string, Card>();
  private lastAnsweredAt = -Infinity;
  private titleCount = 0;
  private frame: number | undefined;
  private pending = false;
  /** How far above the bottom of the conversation a stuck card footer is placed. */
  private stickyBottom = 0;

  constructor(options: {
    /** The scrolling conversation. */
    container: HTMLElement;
    /** Shown above the composer while every card is scrolled out of view. */
    jumpBar: HTMLButtonElement;
    /** The composer, which covers the bottom of the conversation. */
    inputArea: HTMLElement;
    follower: BottomFollower;
    transport: Transport;
  }) {
    this.container = options.container;
    this.jumpBar = options.jumpBar;
    this.inputArea = options.inputArea;
    this.follower = options.follower;
    this.transport = options.transport;
    this.root = document.createElement('div');
    this.root.className = 'dialog-cards';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', 'Requests waiting for your answer');

    // The cards stay the last item of the conversation. Messages are added,
    // the conversation is rebuilt, and kept views are swapped in elsewhere,
    // so new items are moved above the cards after each change. Moving the
    // other items, not the cards, keeps the focus in a card's text field.
    new MutationObserver(() => this.mount()).observe(this.container, { childList: true });

    this.container.addEventListener('scroll', () => this.scheduleUpdate(), { passive: true });
    const sizes = new ResizeObserver(() => this.scheduleUpdate());
    sizes.observe(this.container);
    sizes.observe(this.inputArea);
    sizes.observe(this.root);
    this.jumpBar.addEventListener('click', () => this.jumpToFirstCard());
  }

  /**
   * Show `requests`, the pending requests of `sessionId`, in their order.
   * Pass a null session when no tab is shown. Cards already shown keep their
   * state, such as text typed into them.
   */
  show(sessionId: string | null, requests: DialogRequest[]) {
    if (sessionId !== this.sessionId) {
      for (const card of this.cards.values()) this.dispose(card);
      this.cards.clear();
      this.sessionId = sessionId;
    }
    const now = Date.now();
    const live = new Map<string, DialogRequest>();
    for (const request of requests) {
      if (!request.id || !isDialogMethod(request.method)) continue;
      // Pi and Tau own expiry. Use the original absolute deadline, never a
      // fresh timeout when a snapshot or tab switch shows the request again.
      if (request.expiresAt !== undefined && request.expiresAt <= now) continue;
      live.set(request.id, request);
    }

    let removed = false;
    for (const card of [...this.cards.values()]) {
      if (live.has(card.id)) continue;
      if (card.answer !== undefined) this.collapse(card);
      else this.dispose(card);
      this.cards.delete(card.id);
      removed = true;
    }

    const added: Card[] = [];
    for (const [id, request] of live) {
      if (this.cards.has(id)) continue;
      const card = this.createCard(id, request);
      this.cards.set(id, card);
      this.root.appendChild(card.element);
      added.push(card);
    }

    this.mount();
    if (removed) this.follower.afterRemoval();
    this.scheduleUpdate();
    if (added.length > 0) {
      const followUp = performance.now() - this.lastAnsweredAt < FOLLOW_UP_FOCUS_MS;
      const field = followUp ? added.find(card => card.field)?.field : undefined;
      requestAnimationFrame(() => this.reveal(added[0], field));
    }
  }

  showNotification(request: DialogRequest) {
    const { message, notifyType } = request;
    
    // Create a temporary notification element
    const notification = document.createElement('div');
    notification.className = 'error-message';
    notification.textContent = `${notifyType === 'error' ? '⚠️' : notifyType === 'warning' ? '⚠️' : 'ℹ️'} ${message}`;
    
    // Add to messages container temporarily
    const messagesContainer = document.getElementById('messages');
    if (messagesContainer) {
      messagesContainer.appendChild(notification);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      
      // Remove after 5 seconds
      setTimeout(() => {
        notification.remove();
      }, 5000);
    }
  }

  private createCard(id: string, request: DialogRequest): Card {
    const method = request.method as DialogMethod;
    const element = document.createElement('div');
    element.className = 'dialog-card';
    element.dataset.requestId = id;
    element.dataset.method = method;
    element.setAttribute('role', 'group');

    const title = textElement('div', 'dialog-card-title', request.title || DEFAULT_TITLES[method]);
    title.id = `dialog-card-title-${++this.titleCount}`;
    element.setAttribute('aria-labelledby', title.id);
    element.appendChild(title);

    const footer = document.createElement('div');
    footer.className = 'dialog-card-footer';
    const card: Card = { id, sessionId: this.sessionId, request, element, footer };
    const actions = document.createElement('div');
    actions.className = 'dialog-card-actions';
    footer.appendChild(actions);
    const cancel = () => this.respond(card, { cancelled: true }, 'Cancelled');

    if (method === 'confirm') {
      if (request.message) element.appendChild(textElement('div', 'dialog-card-message', request.message));
      actions.append(
        actionButton('No', 'no', false, () => this.respond(card, { confirmed: false }, 'No')),
        actionButton('Yes', 'yes', true, () => this.respond(card, { confirmed: true }, 'Yes')),
      );
    } else if (method === 'select') {
      const options = document.createElement('div');
      options.className = 'dialog-card-options';
      for (const option of request.options || []) {
        const button = textElement('button', 'dialog-card-option', option) as HTMLButtonElement;
        button.type = 'button';
        button.addEventListener('click', () => this.respond(card, { value: option }, option));
        options.appendChild(button);
      }
      element.appendChild(options);
      actions.append(actionButton('Cancel', 'cancel', false, cancel));
    } else if (method === 'input') {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'dialog-card-input';
      input.placeholder = request.placeholder || '';
      input.enterKeyHint = 'send';
      input.setAttribute('aria-labelledby', title.id);
      const submit = () => {
        const value = input.value.trim();
        if (value) this.respond(card, { value }, value);
        else cancel();
      };
      input.addEventListener('keydown', (event) => {
        if (isImeComposition(event)) return;
        if (event.key === 'Enter') submit();
      });
      element.appendChild(input);
      card.field = input;
      actions.append(actionButton('Cancel', 'cancel', false, cancel), actionButton('Submit', 'submit', true, submit));
    } else {
      const textarea = document.createElement('textarea');
      textarea.className = 'dialog-card-textarea';
      textarea.value = request.prefill || '';
      textarea.setAttribute('aria-labelledby', title.id);
      element.appendChild(textarea);
      card.field = textarea;
      const save = () => {
        const value = textarea.value;
        if (value) this.respond(card, { value }, value);
        else cancel();
      };
      actions.append(actionButton('Cancel', 'cancel', false, cancel), actionButton('Save', 'save', true, save));
    }

    element.appendChild(footer);
    if (request.expiresAt !== undefined) {
      card.timer = setTimeout(() => this.expire(card), Math.max(0, request.expiresAt - Date.now()));
    }
    return card;
  }

  private async respond(card: Card, response: Record<string, unknown>, answer: string) {
    if (card.answer !== undefined || this.cards.get(card.id) !== card) return;
    card.answer = answer;
    this.lastAnsweredAt = performance.now();
    const controls = card.element.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>('button, input, textarea');
    controls.forEach(control => { control.disabled = true; });
    card.element.setAttribute('aria-busy', 'true');
    try {
      await this.transport.send({ type: 'extension_ui_response', id: card.id, sessionId: card.sessionId, ...response });
      // A successful write is not operation completion. The server's list of
      // pending requests, not this acknowledgement, removes the card. That
      // update travels over the WebSocket, so with the socket down the card
      // stays until the reconnect snapshot. Say so rather than freeze.
      if (this.cards.get(card.id) !== card) return;
      this.notice(card, 'status', 'Response sent. Waiting for the server to confirm…');
    } catch (error) {
      // The request was resolved some other way while this reply was sent.
      // It was not this browser's answer, so drop its summary.
      if (card.summary) {
        card.summary.remove();
        return;
      }
      if (this.cards.get(card.id) !== card) return;
      card.answer = undefined;
      controls.forEach(control => { control.disabled = false; });
      card.element.removeAttribute('aria-busy');
      this.notice(card, 'alert', error instanceof Error ? error.message : 'Could not send response. Please retry.');
    }
  }

  private notice(card: Card, role: 'status' | 'alert', text: string) {
    let notice = card.footer.querySelector<HTMLElement>('.dialog-response-notice');
    if (!notice) {
      notice = document.createElement('div');
      card.footer.appendChild(notice);
    }
    notice.className = role === 'alert' ? 'dialog-response-notice dialog-response-error' : 'dialog-response-notice';
    notice.setAttribute('role', role);
    notice.textContent = text;
  }

  /** Replace an answered card with a one-line summary where the card was. */
  private collapse(card: Card) {
    const summary = document.createElement('div');
    summary.className = 'dialog-summary';
    summary.dataset.requestId = card.id;
    const title = oneLine(card.request.title || DEFAULT_TITLES[card.request.method as DialogMethod]);
    const answer = oneLine(card.answer || '');
    summary.title = `${title} → ${answer}`;
    summary.append(
      textElement('span', 'dialog-summary-title', title),
      textElement('span', 'dialog-summary-arrow', '→'),
      textElement('span', 'dialog-summary-answer', answer),
    );
    card.summary = summary;
    this.dispose(card);
    // The summary is a normal conversation item: later messages go below it.
    this.container.insertBefore(summary, this.root.parentNode === this.container ? this.root : null);
  }

  private expire(card: Card) {
    if (this.cards.get(card.id) !== card) return;
    this.dispose(card);
    this.cards.delete(card.id);
    this.mount();
    this.follower.afterRemoval();
    this.scheduleUpdate();
  }

  private dispose(card: Card) {
    if (card.timer) clearTimeout(card.timer);
    card.element.remove();
  }

  private mount() {
    if (this.cards.size === 0) {
      this.root.remove();
    } else if (this.root.parentNode !== this.container) {
      this.container.appendChild(this.root);
    } else {
      while (this.root.nextSibling) this.container.insertBefore(this.root.nextSibling, this.root);
    }
    const pending = this.cards.size > 0;
    if (pending !== this.pending) {
      this.pending = pending;
      this.onPendingChange?.(pending);
    }
  }

  /**
   * Bring a new card into view when the reader follows the conversation. A
   * card taller than the view is shown from its top, so a long command is
   * read from its start; the conversation then stops following.
   */
  private reveal(card: Card, field: HTMLInputElement | HTMLTextAreaElement | undefined) {
    if (!card.element.isConnected) return;
    if (this.follower.following) {
      const view = this.container.getBoundingClientRect();
      const rect = card.element.getBoundingClientRect();
      if (rect.height > this.visibleBottom(view) - view.top) {
        this.follower.setFollowing(false);
        this.scrollTo(rect.top - view.top, 'instant');
      }
    }
    if (field?.isConnected) field.focus();
  }

  private jumpToFirstCard() {
    const first = this.cards.values().next().value;
    if (!first?.element.isConnected) return;
    const top = first.element.getBoundingClientRect().top - this.container.getBoundingClientRect().top;
    this.scrollTo(top, 'smooth');
  }

  /** Scroll so a point `offset` pixels below the top of the view, less a margin, is at the top. */
  private scrollTo(offset: number, behavior: ScrollBehavior) {
    this.container.scrollTo({ top: this.container.scrollTop + offset - 12, behavior });
  }

  /** The bottom of the part of the conversation the composer does not cover. */
  private visibleBottom(view: DOMRect) {
    if (this.inputArea.offsetHeight === 0) return view.bottom;
    return Math.min(view.bottom, this.inputArea.getBoundingClientRect().top);
  }

  private scheduleUpdate() {
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.update();
    });
  }

  /** Keep stuck buttons above the composer, and show the jump bar while every card is out of view. */
  private update() {
    const view = this.container.getBoundingClientRect();
    const visibleBottom = this.visibleBottom(view);
    // At the bottom of the conversation, the last card clears the composer,
    // so a card that fits on screen never has its buttons stuck over it.
    const padding = parseFloat(getComputedStyle(this.container).paddingBottom) || 0;
    const clearance = `${Math.max(0, view.bottom - visibleBottom + STICKY_GAP_PX - padding)}px`;
    if (this.root.style.paddingBottom !== clearance) {
      this.root.style.paddingBottom = clearance;
      this.follower.scrollToBottom();
    }
    let inView = false;
    let stuckError: number | undefined;
    if (this.root.isConnected) {
      for (const card of this.cards.values()) {
        const rect = card.element.getBoundingClientRect();
        if (rect.bottom > view.top && rect.top < visibleBottom) inView = true;
        // A footer that sits above the bottom of its card is stuck. Browsers
        // differ in how the conversation's padding moves the place a footer
        // sticks to, so measure where it is and correct the offset. A footer
        // pushed up against the top of its card cannot move further, so its
        // place says nothing about the offset.
        const footer = card.footer.getBoundingClientRect();
        const contentTop = card.element.firstElementChild!.getBoundingClientRect().top;
        if (stuckError === undefined && rect.bottom - footer.bottom > 2 && footer.top - contentTop > 2) {
          stuckError = footer.bottom - (visibleBottom - STICKY_GAP_PX);
        }
      }
    }
    if (stuckError !== undefined && Math.abs(stuckError) > 0.5) {
      this.stickyBottom += stuckError;
      this.container.style.setProperty('--dialog-card-sticky-bottom', `${this.stickyBottom}px`);
    }
    const count = this.cards.size;
    const showJump = count > 0 && this.root.isConnected && !inView;
    this.jumpBar.classList.toggle('hidden', !showJump);
    if (showJump) {
      this.jumpBar.querySelector('.dialog-jump-label')!.textContent =
        count === 1 ? '1 request waiting for your answer' : `${count} requests waiting for your answer`;
    }
  }
}

export function isDialogMethod(method: unknown): method is DialogMethod {
  return method === 'confirm' || method === 'select' || method === 'input' || method === 'editor';
}

function oneLine(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function textElement(tag: string, className: string, text: string) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function actionButton(label: string, action: string, primary: boolean, onClick: () => void) {
  const button = textElement('button', primary ? 'primary-btn' : 'secondary-btn', label) as HTMLButtonElement;
  button.type = 'button';
  button.dataset.action = action;
  button.addEventListener('click', onClick);
  return button;
}
