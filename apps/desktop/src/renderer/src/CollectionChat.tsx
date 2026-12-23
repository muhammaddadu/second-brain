import type { Agent, AssistantPlan, ReplyView } from '@brain/core';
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
const limits = {
  strict: 'Thanks only',
  cautious: 'Thanks and greetings',
  balanced: 'Thanks, greetings, acknowledgements, check-ins and availability questions',
};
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
        <dt>Tone</dt>
        <dd>{plan.tone}</dd>
        <dt>Reply to</dt>
        <dd>{plan.allow}</dd>
        <dt>Never</dt>
        <dd>{plan.never}</dd>
      </dl>
      <h3>Exact replies</h3>
      <p>
        {limits[plan.sensitivity]}. Only these exact replies can be sent. If several match, only one
        goes out.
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
        Messages older than 20 minutes are skipped. At most one reply every 30 minutes and six in 24
        hours for this person. Keep Second Brain open with this vault selected.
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
      <p>
        WhatsApp will send replies to{' '}
        <strong>
          <bdi>{person.person}</bdi> · {labels.senderLabel(person.scope)}
        </strong>{' '}
        only. Check the number and verify the sending account in WhatsApp → Linked devices.
      </p>
      <Policy {...labels} plan={chat.plan} agent={chat.agent} />
      <div className="lc-rules">
        <h3>Vault rules</h3>
        {view.rules.trim() ? <pre>{view.rules}</pre> : <p>This vault has no written rules.</p>}
        <p>
          {labels.agents[chat.agent]} checks your rules against up to 100 characters from each
          eligible message. Its provider may process that text twice and charge for usage.
        </p>
        <p>
          Only new messages count. Replies go out automatically without asking you again. You can
          pause or remove this at any time.
        </p>
      </div>
      <label className="lc-check">
        <input
          type="checkbox"
          checked={approved}
          onChange={(event) => setApproved(event.currentTarget.checked)}
        />
        I’ve checked the sending account in WhatsApp, reviewed the vault rules and approve sharing
        eligible messages and sending these replies to {labels.senderLabel(person.scope)}.
      </label>
      <div className="lc-footer">
        <button type="button" className="lc-text" onClick={back}>
          Back
        </button>
        <button
          type="button"
          className="lc-btn lc-primary"
          disabled={!approved}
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

function ChooseRecipient({ view, send, connection, senderLabel }: ChatProps) {
  const [contacts, setContacts] = useState<CollectionView['contacts']>(null);
  const connected = view.pairing === 'connected';
  const choose = async () => {
    const result = await send({ type: 'discover', source: 'whatsapp', rulesKey: view.rulesKey });
    if (result) setContacts(result.contacts);
  };
  return (
    <div className="lc-reply-target">
      <h3>Who should get replies?</h3>
      {!connected ? (
        connection
      ) : !contacts ? (
        <>
          <p>
            WhatsApp is connected. Check sender details from the last 7 days to choose one person.
            No message text is read at this step.
          </p>
          <button type="button" className="lc-btn lc-primary" onClick={choose}>
            Choose person <ArrowRight size={14} />
          </button>
        </>
      ) : (
        <>
          <p>Check the phone number. You can start over to choose someone else.</p>
          {!contacts.length && <p role="status">No recent contacts found.</p>}
          <ul className="lc-contacts" aria-label="WhatsApp contacts">
            {contacts.map((contact) => (
              <li key={contact.scope}>
                {/^[1-9]\d{0,14}@s\.whatsapp\.net$/.test(contact.scope) ? (
                  <button
                    type="button"
                    className="lc-pick-recipient"
                    aria-label={`Select ${contact.scope}`}
                    onClick={() =>
                      send({ type: 'recipient', scope: contact.scope, rulesKey: view.rulesKey })
                    }
                  >
                    <span>
                      <strong>
                        <bdi>{contact.person}</bdi>
                      </strong>
                      {senderLabel(contact.scope)}
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ) : (
                  <span>
                    <strong>
                      <bdi>{contact.person}</bdi>
                    </strong>
                    Replies need a direct phone number. WhatsApp only supplied a private ID.
                  </span>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="lc-text" onClick={choose}>
            Check for new contacts
          </button>
        </>
      )}
    </div>
  );
}

function Personalise({
  person,
  provider,
  send,
  attach,
}: {
  person: Person;
  provider: string;
  send: Controls['send'];
  attach: (line: string) => void;
}) {
  const [checked, setChecked] = useState(false);
  return (
    <details className="lc-disclosure">
      <summary>Personalise using a person note</summary>
      <p>
        Read this person’s collected note locally. Choose a line to include with your next message
        to {provider}.
      </p>
      <button
        className="lc-btn"
        type="button"
        onClick={async () => {
          if (await send({ type: 'readContext' })) setChecked(true);
        }}
      >
        Read person note
      </button>
      {checked && !person.context.length && (
        <p role="status">
          No matching note excerpts found. You can describe your preferences in chat.
        </p>
      )}
      {person.context.map((line) => (
        <button key={line} type="button" className="lc-context" onClick={() => attach(line)}>
          {line}
          <ChevronRight size={15} />
        </button>
      ))}
    </details>
  );
}

export function CollectionChat(props: ChatProps) {
  const { view, busy, send, agents, notes, senderLabel } = props;
  const { chat, recipient } = view;
  const [choice, setChoice] = useState<Agent>();
  const [message, setMessage] = useState('');
  const [excerpt, setExcerpt] = useState<{ scope: string; line: string }>();
  const context =
    recipient && recipient.scope === excerpt?.scope && chat?.plan.mode === 'replies'
      ? excerpt.line
      : '';
  const [history, setHistory] = useState<{ message: string; answer: string; token: string }[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [review, setReview] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const available = (['codex', 'claude'] as const).filter((agent) => view.cli[agent]);
  const agent = chat?.agent ?? (choice && view.cli[choice] ? choice : available[0]);
  const provider = agent && agents[agent];
  const enabled = agent && view.cli[agent];
  const canSend = !!enabled && !!message.trim() && !busy;
  const dirty = !!message.trim() || !!context;
  const hasRecipient = chat?.plan.mode === 'replies' && recipient;
  const panel = useRef<HTMLDivElement>(null);
  async function submit() {
    if (!canSend || !agent) return;
    const result = await send({
      type: 'chat',
      message: message.trim(),
      agent,
      ...(context ? { context } : {}),
    });
    if (!result?.chat) return;
    const { answer, token } = result.chat;
    setHistory((old) => [...old, { message: message.trim(), answer, token }].slice(-8));
    setMessage('');
    setExcerpt(undefined);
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
    setExcerpt(undefined);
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
              <strong>
                <MessageCircle size={15} /> <bdi>{recipient.person}</bdi> ·{' '}
                {senderLabel(recipient.scope)}
              </strong>
              <Personalise
                person={recipient}
                provider={agents[chat.agent]}
                send={send}
                attach={(line) => {
                  setExcerpt({ scope: recipient.scope, line });
                  fill(message || 'Use this note excerpt to refine my reply rules.');
                }}
              />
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
              ) : choosing ? (
                <ChooseRecipient {...props} />
              ) : (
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
                {context && (
                  <div className="lc-attached">
                    <span>Include with this message · {context}</span>
                    <button
                      type="button"
                      className="lc-text"
                      aria-label="Remove note excerpt"
                      onClick={() => setExcerpt(undefined)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                )}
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
                {provider} receives your message{chat ? ' and the last question and plan' : ''}
                {context ? ' and selected note excerpt' : ''}.{' '}
                {chat ? 'Changes need your approval.' : 'You choose the contacts yourself.'}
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
          Replies to <bdi>{job.person}</bdi>
        </h3>
        <span className="lc-state" data-alert={!!job.error || uncertain} data-muted={paused}>
          {paused ? 'Paused' : job.error ? 'Needs attention' : 'Active'}
        </span>
      </div>
      <p>
        WhatsApp · {labels.senderLabel(job.scope)} · {labels.agents[job.agent]} ·{' '}
        {labels.intervals[job.plan.minutes]}
      </p>
      <p>
        {job.sent} sent · {job.held} skipped {job.last > 0 && `· Last check ${time(job.last)}`}{' '}
        {!paused && `· Next ${time(job.next)}`}
      </p>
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
      <details className="lc-disclosure">
        <summary>Approved replies and rules</summary>
        <Policy {...labels} plan={job.plan} agent={job.agent} />
      </details>
      {removing ? (
        <div className="lc-slab">
          <strong>Stop automatic replies to {labels.senderLabel(job.scope)}?</strong>
          <p>
            Removing the rules won’t undo messages already sent. Check your phone before setting
            this person up again.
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
    </article>
  );
}
