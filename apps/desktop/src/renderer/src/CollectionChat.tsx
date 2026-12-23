import type { Agent, AssistantPlan, Audience, ReplyView } from '@brain/core';
import {
  ArrowRight,
  ArrowUp,
  ChevronRight,
  MessageCircle,
  NotebookPen,
  Pause,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { CollectionAction, CollectionView } from '../../shared/collections';
import './collection-chat.css';

type Controls = {
  view: CollectionView;
  busy: boolean;
  send: (action: CollectionAction) => Promise<CollectionView | undefined>;
};
type Labels = {
  agents: Record<Agent, string>;
  intervals: Record<AssistantPlan['minutes'], string>;
  senderLabel: (scope: string) => string;
};
type ChatProps = Controls &
  Labels & {
    notes: (plan: AssistantPlan) => void;
    connection: ReactNode;
  };
type Chat = NonNullable<CollectionView['chat']>;
type Person = NonNullable<CollectionView['recipient']>;
type Mode = Audience['mode'];
type Contact = NonNullable<CollectionView['contacts']>[number];
export const audienceNames: Record<Mode, string> = {
  selected: 'Choose people',
  existing: 'Current chats only',
  everyone: 'Everyone, including new chats',
  new: 'New chats only',
};
const audienceHints: Record<Mode, string> = {
  selected: 'Pick people by name or number.',
  existing: 'Keep the list fixed when you start.',
  everyone: 'Add new chats automatically.',
  new: 'Skip chats you already have.',
};
const modes: Mode[] = ['selected', 'existing', 'everyone', 'new'];
export const directNumber = (scope: string) => scope.replace(/^(\d+)@s\.whatsapp\.net$/, '+$1');

export function AudienceChoices({
  choose,
  hint,
}: {
  choose: (mode: Mode) => void;
  hint: Mode | undefined;
}) {
  return (
    <>
      <p>
        Choose who to include. This checks your linked account and reads names and numbers from all
        direct chats, without opening messages.
      </p>
      <div className="lc-audience-grid">
        {modes.map((mode) => (
          <button
            key={mode}
            type="button"
            aria-label={audienceNames[mode]}
            onClick={() => choose(mode)}
          >
            <span>
              <strong>{audienceNames[mode]}</strong>
              {mode === hint && <small>Suggested</small>}
            </span>
            <span>{audienceHints[mode]}</span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
      <p className="lc-scope-hint">
        Phone numbers only. You can leave people out before you confirm.
      </p>
    </>
  );
}

const resultPage = 30;
export function ContactSearch({
  contacts,
  selected,
  toggle,
  exclude = false,
  extra,
  limit,
}: {
  contacts: Contact[];
  selected: string[];
  toggle: (contact: Contact) => void;
  exclude?: boolean;
  extra?: (contact: Contact) => ReactNode;
  limit?: number;
}) {
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(resultPage);
  const needle = query.trim().toLowerCase();
  const digits = needle.replace(/[\s()+-]/g, '');
  const matches = needle
    ? contacts.filter(
        ({ scope, person }) =>
          person.toLowerCase().includes(needle) ||
          scope.toLowerCase().includes(needle) ||
          (/^\d+$/.test(digits) && scope.includes(digits)),
      )
    : contacts;
  const checked = new Set(selected);
  return (
    <>
      <div className="lc-search-people">
        <input
          type="search"
          aria-label="Search people"
          placeholder="Search by name or number"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setVisible(resultPage);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        />
        <span role="status">
          {matches.length} {needle ? 'found' : matches.length === 1 ? 'person' : 'people'}
        </span>
      </div>
      {!matches.length ? (
        <p>
          {needle
            ? 'No matches. Try a different name or number.'
            : 'No eligible direct chats found.'}
        </p>
      ) : (
        <ul
          className="lc-contacts"
          aria-label={exclude ? 'People to exclude' : 'People to include'}
        >
          {matches.slice(0, visible).map((contact) => {
            const on = checked.has(contact.scope);
            return (
              <li key={contact.scope}>
                <label className="lc-check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && limit !== undefined && checked.size >= limit}
                    aria-label={(exclude ? 'Exclude ' : 'Select ') + contact.scope}
                    onChange={() => toggle(contact)}
                  />
                  <span>
                    <strong>
                      <bdi>{contact.person || 'Unnamed sender'}</bdi>
                    </strong>
                    <bdi>{directNumber(contact.scope)}</bdi>
                  </span>
                </label>
                {on && extra?.(contact)}
              </li>
            );
          })}
          {matches.length > visible && (
            <li>
              <button
                type="button"
                className="lc-text"
                onClick={() => setVisible((n) => n + resultPage)}
              >
                Show more
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

function ExcludeNumber({
  add,
  exclude,
  live = false,
  busy = false,
}: {
  add: (scope: string) => Promise<boolean> | boolean;
  exclude: string[];
  live?: boolean;
  busy?: boolean;
}) {
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const digits = text.trim().replace(/[\s()+-]/g, '');
  const scope = `${digits}@s.whatsapp.net`;
  const valid = /^[1-9]\d{0,14}$/.test(digits);
  const duplicate = exclude.includes(scope);
  async function commit() {
    if (!valid || duplicate) {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    if (await add(scope)) {
      setText('');
      setInvalid(false);
      input.current?.setCustomValidity('');
    }
  }
  return (
    <>
      <div className="lc-add-exception">
        <input
          ref={input}
          type="tel"
          autoComplete="off"
          aria-label="Phone number to exclude"
          placeholder="+44 7700 900123"
          value={text}
          disabled={busy}
          onChange={(e) => {
            const value = e.currentTarget.value;
            setText(value);
            setInvalid(false);
            if (!live)
              e.currentTarget.setCustomValidity(
                value ? 'Add the exclusion or clear this field.' : '',
              );
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            }
          }}
        />
        <button className="lc-btn" type="button" disabled={busy} onClick={commit}>
          {live ? 'Exclude number' : 'Add exclusion'}
        </button>
      </div>
      {invalid && (
        <p role="alert">
          {duplicate ? 'Already excluded.' : 'Include the country code and phone number.'}
        </p>
      )}
    </>
  );
}

export function scopeCount(audience: Audience, contacts: Contact[]) {
  if (audience.mode === 'new') return 0;
  if (audience.mode === 'selected') return audience.include.length;
  const excluded = new Set(audience.exclude);
  return contacts.reduce((n, c) => n + Number(!excluded.has(c.scope)), 0);
}
export function AudienceSummary({
  audience,
  count,
  accountLabel,
  people,
  replies = false,
}: {
  audience: Audience;
  count?: number;
  accountLabel?: string;
  people?: string[];
  replies?: boolean;
}) {
  const labels = people?.length ? people : audience.include.map(directNumber);
  return (
    <div className="lc-audience-summary">
      <strong>
        {audience.mode === 'selected' ? 'Selected people' : audienceNames[audience.mode]}
      </strong>
      {count !== undefined && (
        <span>
          {' '}
          · {count} {count === 1 ? 'chat' : 'chats'} now
        </span>
      )}
      {accountLabel && (
        <p>
          WhatsApp account · <bdi>{accountLabel}</bdi>
        </p>
      )}
      {audience.mode === 'selected' && (
        <div className="lc-identities">
          {labels.map((name) => (
            <bdi key={name}>{name}</bdi>
          ))}
        </div>
      )}
      {(audience.mode === 'everyone' || audience.mode === 'new') && (
        <p className="lc-warning">
          {replies
            ? 'Strangers who message you from a new number can receive automatic replies.'
            : 'New chats with strangers will be included automatically.'}
          {audience.mode === 'new' && ' Existing chats stay out.'}
        </p>
      )}
      {audience.mode === 'existing' && (
        <p>This covers the direct chats in your account when you start.</p>
      )}
      {!!audience.exclude.length && (
        <>
          <p>Excluded · {audience.exclude.length}</p>
          <div className="lc-identities">
            {audience.exclude.map((scope) => (
              <bdi key={scope}>{directNumber(scope)}</bdi>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function AudienceEditor({
  audience,
  contacts,
  change,
  accountLabel,
}: {
  audience: Audience;
  contacts: Contact[];
  change: (value: Audience) => void;
  accountLabel: string;
}) {
  const selected = audience.mode === 'selected';
  const ids = selected ? audience.include : audience.exclude;
  const update = (list: string[]) =>
    change({ ...audience, ...(selected ? { include: list } : { exclude: list }) });
  const toggle = (scope: string) =>
    update(ids.includes(scope) ? ids.filter((id) => id !== scope) : [...ids, scope]);
  const count = scopeCount(audience, contacts);
  const byId = new Map(contacts.map((c) => [c.scope, c.person]));
  return (
    <div className="lc-edit-audience">
      <div className="lc-row">
        <strong>{audienceNames[audience.mode]}</strong>
        <span role="status">
          {accountLabel} · {count} {count === 1 ? 'chat' : 'chats'} now
        </span>
      </div>
      <p>
        {selected ? 'Check each phone number before continuing.' : audienceHints[audience.mode]}
      </p>
      {!selected && <h3>Who should be left out?</h3>}
      {!!ids.length && (
        <div className="lc-identities">
          {ids.map((scope) => (
            <button
              key={scope}
              type="button"
              onClick={() => toggle(scope)}
              aria-label={(selected ? 'Deselect ' : 'Remove exclusion ') + scope}
            >
              <bdi>
                {byId.get(scope)} {directNumber(scope)}
              </bdi>
              <X size={13} />
            </button>
          ))}
        </div>
      )}
      {audience.mode !== 'new' && contacts.length > 0 && (
        <ContactSearch
          contacts={contacts}
          selected={ids}
          exclude={!selected}
          toggle={(contact) => toggle(contact.scope)}
        />
      )}
      {!contacts.length && selected && <p>No eligible direct chats found.</p>}
      {(audience.mode === 'everyone' || audience.mode === 'new') && (
        <>
          <p>Exclude a number even if it hasn’t contacted you yet. Include the country code.</p>
          <ExcludeNumber
            exclude={ids}
            add={(scope) => {
              toggle(scope);
              return true;
            }}
          />
        </>
      )}
    </div>
  );
}

export function InstalledAudience({
  audience,
  id,
  kind,
  send,
  busy,
}: Pick<Controls, 'send' | 'busy'> & {
  audience: Audience;
  id: string;
  kind: 'notes' | 'replies';
}) {
  return (
    <>
      <AudienceSummary audience={audience} replies={kind === 'replies'} />
      {audience.mode !== 'selected' && (
        <details className="lc-disclosure">
          <summary>Exclude a number</summary>
          <p>
            Enter a number with its country code. This stops future{' '}
            {kind === 'replies' ? 'replies' : 'updates'} for that number. To include it again,
            remove this schedule and set it up again.
          </p>
          <ExcludeNumber
            live
            busy={busy}
            exclude={audience.exclude}
            add={async (scope) => !!(await send({ type: 'exclude', id, kind, scope }))}
          />
        </details>
      )}
    </>
  );
}
const shortcuts = ['Keep notes about my projects', 'Reply for me on WhatsApp'];

function Policy({ plan, agents, agent, intervals }: Pick<Chat, 'plan' | 'agent'> & Labels) {
  const examples = new Map<string, { when: string; example: string; answers: string[] }>();
  for (const rule of plan.rules) {
    const key = JSON.stringify([rule.when, rule.example]);
    const existing = examples.get(key);
    if (existing) existing.answers.push(rule.say);
    else examples.set(key, { when: rule.when, example: rule.example, answers: [rule.say] });
  }
  return (
    <div className="lc-policy">
      <p className="lc-policy-meta">
        {agents[agent]} · {intervals[plan.minutes]} · {plan.sensitivity}
      </p>
      <dl>
        <dt>When</dt>
        <dd>
          {plan.sensitivity === 'strict'
            ? 'Only unmistakable matches'
            : plan.sensitivity === 'cautious'
              ? 'Clear, low-risk exchanges'
              : 'Low-risk exchanges, including questions the conversation can answer'}
        </dd>
        <dt>Tone</dt>
        <dd>{plan.tone}</dd>
        <dt>Reply to</dt>
        <dd>{plan.allow}</dd>
        <dt>Never</dt>
        <dd>{plan.never}</dd>
      </dl>
      <h3>How a reply might sound</h3>
      <p>
        {agents[agent]} writes a new reply using this conversation, your writing style and relevant
        notes. A second AI check can stop it. These examples show the tone. Actual wording will
        vary.
      </p>
      <ul className="lc-rule-list">
        {Array.from(examples, ([key, rule]) => (
          <li key={key}>
            <strong>{rule.when}</strong>
            <div className="lc-rule-example">
              <span>{rule.example}</span>
              <ArrowRight size={14} aria-label="Reply" />
              <div className="lc-answers">
                {rule.answers.map((answer) => (
                  <span key={answer}>{answer}</span>
                ))}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <h3>Stay silent</h3>
      <p>Skip sensitive messages and anything outside these rules. Never make a commitment.</p>
      <ul className="lc-silent">
        {plan.holds.map((hold) => (
          <li key={hold}>{hold}</li>
        ))}
      </ul>
      <p>
        Only messages that arrive after you enable replies qualify. Messages older than 20 minutes
        are skipped. At most one reply every 30 minutes and six in 24 hours per person. Keep Second
        Brain open with this vault selected.
      </p>
      {plan.minutes > 20 && (
        <p className="lc-warning">
          This interval is longer than 20 minutes. Messages may expire between checks. Ask for
          15-minute checks in chat for more frequent coverage.
        </p>
      )}
      <details className="lc-disclosure">
        <summary>Delivery limits</summary>
        <p>
          WhatsApp’s bridge can turn business messages into plain text, so they may look like
          personal messages. Sending and recording delivery happen separately. If delivery is
          uncertain, replies pause so you can check your phone.
        </p>
      </details>
    </div>
  );
}

function ReplyReview({
  view,
  send,
  chat,
  person,
  back,
  clear,
  ...labels
}: Controls & Labels & { chat: Chat; person: Person; back: () => void; clear: () => void }) {
  const [approved, setApproved] = useState(false);
  const [sharing, setSharing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="lc-confirm">
      <div className="lc-row">
        <h2 tabIndex={-1} ref={heading}>
          Review automatic replies
        </h2>
        <button type="button" className="lc-text" onClick={back}>
          Edit in chat
        </button>
      </div>
      <AudienceSummary {...person} replies />
      <p>
        Check the sending account in WhatsApp → Linked devices. To change who’s included, start
        over.
      </p>
      <Policy {...labels} plan={chat.plan} agent={chat.agent} />
      <div className="lc-rules">
        <h3>Vault rules</h3>
        <p>These stay on this computer.</p>
        {view.rules.trim() ? <pre>{view.rules}</pre> : <p>This vault has no written rules.</p>}
        <h3>What the AI will see</h3>
        <p>
          For each eligible message, {labels.agents[chat.agent]} receives your reply rules and the
          following context for that person. The provider may process it twice to write and check
          the reply, and may charge for usage.
        </p>
        <ul className="lc-silent">
          <li>The incoming message, up to 1,500 characters.</li>
          <li>
            Up to 10 previous messages from the last 14 days, up to 500 characters each, including
            examples of how you write.
          </li>
          <li>Up to three matching lines from their person note, up to 300 characters each.</li>
        </ul>
        <p>
          For a first conversation, the AI uses the incoming message and your instructions only. AI
          can misunderstand context or reveal information. Replies go out automatically without a
          chance to edit them first.
        </p>
      </div>
      <label className="lc-check">
        <input
          type="checkbox"
          checked={sharing}
          onChange={(event) => setSharing(event.currentTarget.checked)}
        />
        I approve sharing this context with {labels.agents[chat.agent]} for each eligible message.
      </label>
      <label className="lc-check">
        <input
          type="checkbox"
          checked={approved}
          onChange={(event) => setApproved(event.currentTarget.checked)}
        />
        <span>
          I approve automatic replies for{' '}
          <strong>
            {person.audience.mode === 'selected'
              ? 'the selected people'
              : audienceNames[person.audience.mode]}
          </strong>
          {person.audience.exclude.length > 0 ? ' with the exclusions shown above' : ''}. I’ve
          checked the sending account and reviewed the vault rules.
        </span>
      </label>
      <div className="lc-footer">
        <button type="button" className="lc-text" onClick={back}>
          Back
        </button>
        <button
          type="button"
          className="lc-btn lc-primary"
          disabled={!approved || !sharing}
          onClick={async () => {
            if (await send({ type: 'enableReplies', token: chat.token, rulesKey: view.rulesKey }))
              clear();
          }}
        >
          Enable automatic replies
        </button>
      </div>
    </div>
  );
}

function ChooseRecipient({
  view,
  send,
  connection,
  onReady,
}: ChatProps & { onReady: (token: string) => void }) {
  const [draft, setDraft] = useState<{ audience: Audience; contacts: Contact[]; label: string }>();
  const choose = async (mode: Mode) => {
    const result = await send({ type: 'discover', source: 'whatsapp', rulesKey: view.rulesKey });
    if (result?.contacts)
      setDraft({
        audience: { mode, include: [], exclude: [] },
        contacts: result.contacts,
        label: result.accountLabel,
      });
  };
  if (view.pairing !== 'connected') return <div className="lc-reply-target">{connection}</div>;
  if (!draft)
    return (
      <div className="lc-reply-target">
        <h3>Who can receive automatic replies?</h3>
        <AudienceChoices choose={choose} hint={view.chat?.plan.audience} />
      </div>
    );
  const { audience, contacts, label } = draft;
  const count = scopeCount(audience, contacts);
  return (
    <form
      className="lc-reply-target"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!count && (audience.mode === 'selected' || audience.mode === 'existing')) return;
        const result = await send({ type: 'recipient', audience, rulesKey: view.rulesKey });
        if (result?.chat && result.recipient) onReady(result.chat.token);
      }}
    >
      <AudienceEditor
        audience={audience}
        contacts={contacts}
        accountLabel={label}
        change={(next) => setDraft({ ...draft, audience: next })}
      />
      <div className="lc-footer">
        <button type="button" className="lc-text" onClick={() => setDraft(undefined)}>
          Change audience
        </button>
        <button
          type="submit"
          className="lc-btn lc-primary"
          disabled={!count && (audience.mode === 'selected' || audience.mode === 'existing')}
        >
          Review replies <ArrowRight size={14} />
        </button>
      </div>
    </form>
  );
}
export function CollectionChat(props: ChatProps) {
  const { view, busy, send, agents, notes } = props;
  const { chat, recipient } = view;
  const [choice, setChoice] = useState<Agent>();
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<{ message: string; answer: string; token: string }[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [review, setReview] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const available = (['codex', 'claude'] as const).filter((agent) => view.cli[agent]);
  const agent = chat?.agent ?? (choice && view.cli[choice] ? choice : available[0]);
  const provider = agent && agents[agent];
  const enabled = agent && view.cli[agent];
  const canSend = !!enabled && !!message.trim() && !busy;
  const dirty = !!message.trim();
  const hasRecipient = chat?.plan.mode === 'replies' && recipient;
  const panel = useRef<HTMLDivElement>(null);
  async function submit() {
    if (!canSend || !agent) return;
    const result = await send({
      type: 'chat',
      message: message.trim(),
      agent,
    });
    if (!result?.chat) return;
    const { answer, token } = result.chat;
    setHistory((old) => [...old, { message: message.trim(), answer, token }].slice(-8));
    setMessage('');

    setReview('');
    if (result.chat.plan.mode !== 'replies') setChoosing(false);
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' }));
  }
  const fill = (text: string) => {
    setMessage(text);
    input.current?.focus();
    requestAnimationFrame(() => input.current?.scrollIntoView({ block: 'center' }));
  };
  const clear = () => {
    setHistory([]);
    setMessage('');
    setChoosing(false);

    setReview('');
  };
  if (!agent && !chat)
    return (
      <details className="lc-disclosure">
        <summary>Set up with Codex or Claude Code</summary>
        <p>
          Install either command-line app, sign in and refresh to chat or set up automatic replies.
          You can set up notes below without AI.
        </p>
      </details>
    );
  return (
    <fieldset className="lc-chat" disabled={busy} aria-label="Collection assistant">
      {chat && (
        <div className="lc-row">
          <strong>Setup with {provider}</strong>
          <button
            className="lc-text"
            type="button"
            onClick={async () => {
              if (await send({ type: 'resetChat' })) clear();
            }}
          >
            <RotateCcw size={14} />
            Start over
          </button>
        </div>
      )}
      {chat?.ready && hasRecipient && review && review === chat.token && !dirty ? (
        <ReplyReview
          {...props}
          chat={chat}
          person={recipient}
          key={chat.token + view.rulesKey}
          back={() => setReview('')}
          clear={clear}
        />
      ) : (
        <>
          {chat && (
            <div className="lc-dialogue" ref={panel}>
              {history.length > 1 && (
                <details className="lc-disclosure">
                  <summary>Earlier messages</summary>
                  {history.slice(0, -1).map((turn) => (
                    <div key={turn.token}>
                      <p className="lc-mine">{turn.message}</p>
                      <p>{turn.answer}</p>
                    </div>
                  ))}
                </details>
              )}
              {history.length > 0 && <p className="lc-mine">{history.at(-1)?.message}</p>}
              <p aria-live="polite" className="lc-answer">
                {chat.answer}
              </p>
            </div>
          )}
          {hasRecipient && (
            <div className="lc-reply-target">
              <AudienceSummary {...recipient} replies />
              <p>Start over to choose a different audience.</p>
            </div>
          )}
          {chat?.plan.mode === 'replies' && choosing && !recipient && (
            <div hidden={!chat.ready || dirty || !enabled}>
              <ChooseRecipient {...props} onReady={setReview} />
            </div>
          )}
          {chat?.ready && !dirty && enabled && (
            <div className="lc-chat-next">
              {chat.plan.mode === 'notes' ? (
                <>
                  {chat.plan.people.length > 0 && (
                    <p>Choose the matching contacts yourself for {chat.plan.people.join(', ')}.</p>
                  )}
                  <button
                    type="button"
                    className="lc-btn lc-primary"
                    onClick={() => notes(chat.plan)}
                  >
                    Choose source <ArrowRight size={14} />
                  </button>
                </>
              ) : recipient ? (
                <button
                  className="lc-btn lc-primary"
                  type="button"
                  onClick={() => setReview(chat.token)}
                >
                  Review replies <ArrowRight size={14} />
                </button>
              ) : choosing ? null : (
                <button
                  className="lc-btn lc-primary"
                  type="button"
                  onClick={async () => {
                    if (await send({ type: 'detect' })) setChoosing(true);
                  }}
                >
                  Check WhatsApp <ArrowRight size={14} />
                </button>
              )}
            </div>
          )}
          {!enabled ? (
            <p role="alert">Install {provider}, sign in and refresh to continue.</p>
          ) : (
            <>
              <div className="lc-composer">
                <textarea
                  ref={input}
                  rows={chat ? 2 : 3}
                  maxLength={1200}
                  value={message}
                  aria-label="Message"
                  placeholder={
                    chat ? 'Reply or ask for a change…' : 'What would you like Second Brain to do?'
                  }
                  onChange={(event) => setMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                />
                <div className="lc-row">
                  {!chat && available.length > 1 ? (
                    <select
                      aria-label="AI provider"
                      value={agent}
                      onChange={(e) => setChoice(e.target.value === 'codex' ? 'codex' : 'claude')}
                    >
                      {available.map((a) => (
                        <option key={a} value={a}>
                          {agents[a]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <strong>{provider}</strong>
                  )}
                  <button
                    type="button"
                    className="lc-btn lc-primary"
                    disabled={!canSend}
                    onClick={submit}
                  >
                    Send <ArrowUp size={15} />
                  </button>
                </div>
              </div>
              <p className="lc-chat-privacy">
                {provider} receives your message{chat ? ' and the last question and plan' : ''}.{' '}
                {chat ? 'Changes need your approval.' : 'You choose who’s included.'}
              </p>
              {!chat && (
                <div className="lc-shortcuts">
                  {shortcuts.map((text, i) => (
                    <button key={text} type="button" className="lc-btn" onClick={() => fill(text)}>
                      {i === 0 ? <NotebookPen size={15} /> : <MessageCircle size={15} />}
                      {text}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </fieldset>
  );
}

export function InstalledReply({
  job,
  send,
  busy,
  time,
  ...labels
}: Pick<Controls, 'busy' | 'send'> & Labels & { job: ReplyView; time: (at: number) => string }) {
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const stop = async (type: 'pauseReplies' | 'removeReplies') => {
    setPending(true);
    try {
      await send({ type, id: job.id });
    } finally {
      setPending(false);
    }
  };
  const [checked, setChecked] = useState(false);
  const { id, paused, uncertain } = job;
  return (
    <article className="lc-job">
      <div className="lc-row">
        <h3>
          {job.audience &&
          (job.audience.mode !== 'selected' || job.audience.include.length !== 1) ? (
            'WhatsApp replies'
          ) : (
            <>
              Replies to <bdi>{job.person}</bdi>
            </>
          )}
        </h3>
        <span className="lc-state" data-alert={!!job.error || uncertain} data-muted={paused}>
          {paused ? 'Paused' : job.error ? 'Needs attention' : 'Active'}
        </span>
      </div>
      <p>
        {job.accountLabel || labels.senderLabel(job.scope)} · {labels.agents[job.agent]} ·{' '}
        {labels.intervals[job.plan.minutes]}
      </p>
      <p>
        {job.sent} sent · {job.held} skipped {job.last > 0 && `· Last check ${time(job.last)}`}{' '}
        {!paused && `· Next ${time(job.next)}`}
      </p>
      {job.legacy && (
        <p className="lc-warning">
          This older schedule is paused. Remove it and create a new one to review how the AI writes
          and sends replies.
        </p>
      )}
      {job.status && <p>{job.status}</p>}
      {job.error && !uncertain && <p className="lc-warning">{job.error}</p>}
      {uncertain && (
        <div className="lc-inset">
          <p className="lc-warning">
            Delivery is uncertain. Check WhatsApp on your phone. Second Brain won’t retry that
            message.
          </p>
          <label className="lc-check">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.currentTarget.checked)}
            />
            I checked delivery on my phone.
          </label>
        </div>
      )}
      {removing ? (
        <div className="lc-slab">
          <strong>Remove this automatic reply schedule?</strong>
          <p>
            Removing the rules won’t undo messages already sent. Check your phone before setting up
            replies again.
          </p>
          <div className="lc-actions">
            <button
              type="button"
              className="lc-btn"
              disabled={pending}
              onClick={() => setRemoving(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="lc-btn lc-danger"
              disabled={pending}
              onClick={() => stop('removeReplies')}
            >
              Confirm removal
            </button>
          </div>
        </div>
      ) : (
        <div className="lc-actions">
          {!job.legacy && (
            <button
              type="button"
              className="lc-btn"
              disabled={pending || (paused && (busy || (uncertain && !checked)))}
              onClick={async () => {
                setChecked(false);
                if (paused) await send({ type: 'resumeReplies', id, checked });
                else await stop('pauseReplies');
              }}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
              {paused ? 'Resume replies' : 'Pause replies'}
            </button>
          )}
          <button
            type="button"
            className="lc-text"
            disabled={pending}
            onClick={() => setRemoving(true)}
          >
            Remove replies
          </button>
        </div>
      )}
      {job.audience && (
        <InstalledAudience id={id} audience={job.audience} kind="replies" busy={busy} send={send} />
      )}
      {!job.legacy && (
        <details className="lc-disclosure">
          <summary>Reply rules and examples</summary>
          <Policy {...labels} plan={job.plan} agent={job.agent} />
        </details>
      )}
    </article>
  );
}
