import type { AssistantPlan, Audience, CollectionSource, CollectionSpec } from '@brain/core';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clock3,
  Copy,
  FileJson2,
  FolderOpen,
  FolderTree,
  Loader2,
  Mail,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Unlink,
  UsersRound,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { CollectionAction, CollectionView, JobView, Preset } from '../../shared/collections';
import './collections.css';
import {
  AudienceChoices,
  AudienceEditor,
  AudienceSummary,
  audienceNames,
  CollectionChat,
  ContactSearch,
  InstalledAudience,
  InstalledReply,
  scopeCount,
  directNumber as senderLabel,
} from './CollectionChat';

type Step = 'library' | 'source' | 'settings' | 'preview';
type Controls = {
  view: CollectionView;
  busy: boolean;
  send: (action: CollectionAction) => Promise<CollectionView | undefined>;
};
type Props = {
  root: string;
  preset?: Preset | undefined;
  onOpen: (path: string) => void;
  onRefresh: () => Promise<void>;
};
const names = { linked: 'People & Projects', people: 'People', projects: 'Projects' };
const sources = {
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  outlook: { label: 'Outlook', icon: Mail },
  file: { label: 'JSON feed', icon: FileJson2 },
  sample: { label: 'Sample', icon: BookOpen },
};
const agents = { codex: 'Codex', claude: 'Claude Code', local: 'Local excerpts' };
const intervals = { 15: 'Every 15 minutes', 30: 'Every 30 minutes', 60: 'Hourly', 1440: 'Daily' };
const durations = { 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days' };
type Contact = Pick<CollectionSpec, 'scope' | 'person'>;
type Picker = { options: Contact[] };
const senderLimit = 8;
const canDetect = (source: CollectionSource) => source === 'whatsapp' || source === 'outlook';
const blank: CollectionSpec = {
  source: 'whatsapp',
  kind: 'linked',
  scope: '',
  project: '',
  person: '',
  host: 'manual',
  minutes: 30,
  agent: 'local',
  depth: 'brief',
  days: 7,
};
function initial({ kind, source }: Preset): CollectionSpec {
  return source === 'sample'
    ? { ...blank, kind, source, scope: 'trail', person: 'Rowan Mills', project: 'Trail guide' }
    : { ...blank, kind, source };
}
const time = (at: number) =>
  at
    ? new Date(at).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Pending';
const cadence = (spec: CollectionSpec) =>
  spec.host === 'manual' ? 'On demand' : intervals[spec.minutes];
function contactsFor({ scope, person, additional }: CollectionSpec): Contact[] {
  return scope ? [{ scope, person }, ...(additional ?? [])] : [];
}
function jobTitle(spec: CollectionSpec) {
  if (spec.audience) return spec.kind === 'people' ? 'People' : spec.project;
  const people = spec.additional?.length
    ? `${String(1 + spec.additional.length)} people`
    : spec.person;
  if (spec.kind === 'people') return people;
  return spec.kind === 'projects' ? spec.project : `${people} · ${spec.project}`;
}
function Senders({ spec }: { spec: CollectionSpec }) {
  if (spec.audience) return <AudienceSummary audience={spec.audience} />;
  return (
    <ul className="lc-senders" aria-label="Selected senders">
      {contactsFor(spec).map(({ scope, person }) => (
        <li key={scope}>
          <strong>
            <bdi>{person}</bdi>
          </strong>
          <bdi>{senderLabel(scope)}</bdi>
        </li>
      ))}
    </ul>
  );
}
const noteBase = (path: string) => path.replace(/\.(?:md|note\.json)$/i, '');

// Generated person filenames include identity suffixes. Keep exact paths in details
// and match the short namesake label used in project updates.
function noteNames(paths: string[]) {
  const groups = new Map<string, string[]>();
  const titleOf = (base: string) =>
    base.startsWith('People/')
      ? base.slice('People/'.length).replace(/ [a-f0-9]{10}$/i, '')
      : base.replace(/^Projects\//, '');
  for (const base of new Set(paths.map(noteBase))) {
    const title = titleOf(base).toLowerCase();
    groups.set(title, [...(groups.get(title) ?? []), base]);
  }
  return (path: string, title?: string) => {
    const base = noteBase(path);
    const label = title || titleOf(base);
    const group = groups.get(label.toLowerCase());
    if (!group || group.length < 2 || !group.includes(base)) return label;
    if (base.startsWith('Projects/')) return `${label} (project)`;
    const suffix = base.slice(-4);
    const unique = group.every((other) => other === base || !other.endsWith(suffix));
    return `${label} (${unique ? suffix : group.indexOf(base) + 1})`;
  };
}
function SourceDetails({ spec, paths = [] }: { spec: CollectionSpec; paths?: string[] }) {
  return (
    <details className="lc-disclosure lc-details">
      <summary>Source details</summary>
      {!spec.audience && <Senders spec={spec} />}
      {paths.map((path) => (
        <code key={path}>{path}</code>
      ))}
    </details>
  );
}
function message(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method .*?: Error: /, '')
    : 'Please check the connection and try again.';
}

// The connecting line and two index cards echo the links between the actual notes.
function IndexCards() {
  return (
    <svg
      className="lc-art"
      aria-hidden="true"
      viewBox="0 0 284 162"
      fill="none"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g stroke="currentColor" opacity=".25">
        <path d="M3 65h35m-22-10h28m182 58h53m-42 9h29" />
        <circle cx="88" cy="40" r="33" strokeDasharray="2 5" />
        <circle cx="193" cy="104" r="51" strokeDasharray="2 5" />
      </g>
      <g transform="rotate(-10 84 85)">
        <rect x="38" y="31" width="100" height="112" rx="7" fill="var(--lc-soft)" />
        <rect
          x="38"
          y="26"
          width="100"
          height="112"
          rx="7"
          fill="var(--raised)"
          stroke="var(--lc-line)"
        />
        <circle cx="88" cy="69" r="27" fill="var(--lc-sage)" />
        <g stroke="var(--lc-leaf)" fill="var(--raised)">
          <circle cx="88" cy="62" r="9" />
          <path d="M70 85q4-11 18-11t18 11a25 25 0 0 1-36 0Z" />
        </g>
        <path d="M61 110h53M72 119h32" stroke="currentColor" opacity=".5" strokeWidth="3" />
      </g>
      <g transform="rotate(9 198 77)">
        <path
          d="M147 43q0-6 6-6h30l9 9h47q6 0 6 6v63q0 6-6 6h-86q-6 0-6-6Z"
          fill="var(--lc-peach)"
          stroke="var(--lc-rust)"
        />
        <rect
          x="156"
          y="51"
          width="80"
          height="54"
          rx="4"
          fill="var(--raised)"
          stroke="var(--lc-line)"
        />
        <path d="M164 60h37m-37 6h50" stroke="var(--lc-line)" />
        <rect
          x="145"
          y="73"
          width="102"
          height="51"
          rx="6"
          fill="var(--lc-peach)"
          stroke="var(--lc-rust)"
        />
        <path d="m171 106 14-15 10 9 15-19 15 25Z" stroke="var(--lc-rust)" />
      </g>
      <path
        d="M128 83c19 0-7-64 44-43q33 14 48-11"
        stroke="var(--lc-rust)"
        strokeWidth="2"
        strokeDasharray="4 5"
      />
      <g fill="var(--lc-rust)">
        <circle cx="128" cy="83" r="4" />
        <circle cx="220" cy="29" r="4" />
      </g>
    </svg>
  );
}

function Library({ begin }: { begin: (preset: Preset) => void }) {
  return (
    <div className="lc-library">
      <div className="lc-row">
        <h2>Collection library</h2>
        <button
          type="button"
          className="lc-text"
          onClick={() => begin({ source: 'sample', kind: 'linked' })}
        >
          <Play size={14} /> Try sample
        </button>
      </div>
      <button
        type="button"
        className="lc-choice lc-feature"
        onClick={() => begin({ kind: 'linked', source: 'whatsapp' })}
      >
        <span>
          <strong>{names.linked}</strong>
          <span>Give each person a note and link their updates to a shared project.</span>
          <span className="lc-cta">
            Set up collection <ArrowRight size={15} />
          </span>
        </span>
        <IndexCards />
      </button>
      <div className="lc-pair">
        <button
          type="button"
          className="lc-choice"
          onClick={() => begin({ kind: 'people', source: 'whatsapp' })}
        >
          <span className="lc-tile">
            <UsersRound size={20} />
          </span>
          <span>
            <strong>People</strong>
            <span>See what each person said and how they write.</span>
          </span>
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          className="lc-choice"
          onClick={() => begin({ kind: 'projects', source: 'whatsapp' })}
        >
          <span className="lc-tile lc-tile-rust">
            <FolderTree size={20} />
          </span>
          <span>
            <strong>Projects</strong>
            <span>See who said what about a project and when.</span>
          </span>
          <ChevronRight size={16} />
        </button>
      </div>
      <p className="lc-hint">
        <ShieldCheck size={16} /> Choose who to include from WhatsApp, Outlook or a JSON feed.
        Review the changes before installing.
      </p>
    </div>
  );
}

function Handoff({ job }: { job: JobView }) {
  const [copied, setCopied] = useState('');
  const host = agents[job.spec.agent];
  async function copy() {
    try {
      await navigator.clipboard.writeText(job.handoff);
      setCopied('Copied');
    } catch {
      setCopied('Select and copy the instructions above.');
    }
  }
  return (
    <details className="lc-disclosure" open={!job.hostRun && !job.paused}>
      <summary>{job.hostRun ? 'Schedule instructions' : `Finish setup in ${host}`}</summary>
      <p>
        Install the brain CLI in Settings → Agent access. Copy these instructions into {host} on
        this computer. Replace any older task for this collection. Second Brain’s own timer stays
        off.
      </p>
      <p>
        {job.spec.agent === 'codex'
          ? 'Use a local project in ChatGPT desktop. Keep the app open.'
          : 'Use a local Claude Desktop task if it supports this interval. A Claude Code /loop requires an active session and can expire.'}
      </p>
      <pre>{job.handoff}</pre>
      <button type="button" className="lc-btn" onClick={copy}>
        <Copy size={15} /> Copy instructions
      </button>{' '}
      <span role="status">{copied}</span>
      {job.hostRun > 0 && <p>Last host run · {time(job.hostRun)}</p>}
    </details>
  );
}

function Installed({
  job,
  view,
  busy,
  send,
  edit,
  onOpen,
}: { job: JobView; edit: () => void; onOpen: Props['onOpen'] } & Controls) {
  const [removing, setRemoving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { id, spec, paused, error } = job;
  const running = view.running === id;
  const external = spec.host === 'external';
  const intervalMs = spec.minutes * 60_000;
  const overdue =
    external &&
    !paused &&
    !running &&
    job.hostRun > 0 &&
    Date.now() >= job.hostRun + 2 * intervalMs;
  const status = running
    ? 'Updating'
    : error || overdue
      ? 'Needs attention'
      : paused
        ? 'Paused'
        : external && !job.hostRun
          ? 'Awaiting first host run'
          : spec.host === 'manual'
            ? 'On demand'
            : external
              ? 'Request processed'
              : 'Scheduled';
  const SourceIcon = sources[spec.source].icon;
  const limitLinks = 8;
  const readable = noteNames(view.jobs.flatMap((item) => item.paths));
  return (
    <article className="lc-job">
      <div className="lc-row">
        <h3>{jobTitle(spec)}</h3>
        <span
          className="lc-state"
          data-alert={!!error || overdue}
          data-muted={paused || running || status === 'Awaiting first host run'}
        >
          {status}
        </span>
      </div>
      <p className="lc-inline">
        <SourceIcon size={15} />
        {sources[spec.source].label} ·{' '}
        {spec.kind === 'projects' && !spec.audience && !spec.additional?.length && (
          <>{spec.person} · </>
        )}
        {agents[spec.agent]}
        {spec.host !== 'manual' && ` · ${cadence(spec)}`}
      </p>
      <p className="lc-inline">
        <Clock3 size={15} /> Last run {time(job.last)} · {job.count} new · {job.total} total
        {!paused && spec.host === 'desktop' && ` · Next ${time(job.next)}`}
      </p>
      {error && <p className="lc-warning">{error}</p>}
      {overdue && (
        <p className="lc-warning">
          No host run since {time(job.hostRun)}. Check the task in {agents[spec.agent]} and make
          sure this computer is awake when it runs.
        </p>
      )}
      {spec.audience && (
        <InstalledAudience audience={spec.audience} id={id} kind="notes" busy={busy} send={send} />
      )}
      {job.paths.length > 0 && (
        <div className="lc-links">
          {(expanded ? job.paths : job.paths.slice(0, limitLinks)).map((path) => (
            <button key={path} className="lc-text" type="button" onClick={() => onOpen(path)}>
              {path.startsWith('People/') ? <UsersRound size={14} /> : <FolderTree size={14} />}
              {readable(path)}
            </button>
          ))}
          {job.paths.length > limitLinks && (
            <button type="button" className="lc-text" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Show fewer notes' : `Show all ${job.paths.length} notes`}
            </button>
          )}
        </div>
      )}
      {(!spec.audience || job.paths.length > 0) && <SourceDetails spec={spec} paths={job.paths} />}
      {external && <Handoff job={job} />}
      {removing ? (
        <div className="lc-slab">
          <strong>Remove this collection?</strong>
          <p>
            Existing notes will stay in the vault.{' '}
            {external && 'Also delete the scheduled task in your agent.'} Account connections are
            separate.
          </p>
          <div className="lc-actions">
            <button type="button" className="lc-btn" onClick={() => setRemoving(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="lc-btn lc-danger"
              disabled={busy}
              onClick={() => send({ type: 'remove', id })}
            >
              Remove collection
            </button>
          </div>
        </div>
      ) : (
        <div className="lc-actions">
          <button
            type="button"
            className="lc-btn"
            disabled={busy || running || paused}
            onClick={() => send({ type: 'run', id })}
          >
            <RefreshCw size={14} />
            Run now
          </button>
          <button
            type="button"
            className="lc-btn"
            disabled={busy || (running && paused)}
            onClick={() => send({ type: paused ? 'resume' : 'pause', id })}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button type="button" className="lc-text" disabled={busy || running} onClick={edit}>
            {error ? 'Repair' : 'Edit'}
          </button>
          <button
            type="button"
            className="lc-text lc-end"
            disabled={busy}
            onClick={() => setRemoving(true)}
          >
            Remove
          </button>
        </div>
      )}
    </article>
  );
}

const syncNotice =
  'This unofficial WhatsApp connection can read your account and saves synced chats on this computer, including chats you don’t select. Unlink it in WhatsApp to stop syncing.';

function BridgeInstaller({ view, send, editing }: Controls & { editing: boolean }) {
  const installed = view.readiness.managed || view.readiness.whatsapp === 'managed';
  return (
    <>
      <p>{syncNotice}</p>
      {!installed && (
        <p>
          Installation needs Git, Go 1.26 or later and a C compiler.{' '}
          {!view.readiness.build &&
            !editing &&
            'Some of these tools are missing. Install them and check again.'}
        </p>
      )}
      <div className="lc-actions">
        {installed || view.readiness.build || editing ? (
          <button
            className="lc-btn lc-primary"
            type="button"
            onClick={() => send({ type: 'installBridge' })}
          >
            {installed ? 'Start syncing' : 'Install and start syncing'}
          </button>
        ) : (
          <CheckAgain send={send} />
        )}
      </div>
    </>
  );
}
function CheckAgain({ send }: Pick<Controls, 'send'>) {
  return (
    <button type="button" className="lc-btn" onClick={() => send({ type: 'detect' })}>
      <RefreshCw size={14} />
      Check again
    </button>
  );
}
function ChooseFolder({ send }: Pick<Controls, 'send'>) {
  return (
    <>
      <p>
        Select the whatsapp-bridge folder with the store directory. Use a trusted verygoodplugins
        bridge running on port 8080.
      </p>
      <div className="lc-actions">
        <button className="lc-btn" type="button" onClick={() => send({ type: 'bridge' })}>
          <FolderOpen size={15} />
          Choose bridge folder
        </button>
      </div>
    </>
  );
}
function WhatsApp({ editing, ...controls }: Controls & { editing: boolean }) {
  const { view, send } = controls;
  const status = view.readiness.whatsapp;
  const [setup, setSetup] = useState(false);
  if (view.pairing === 'connected') return <p>WhatsApp connected</p>;
  if (view.qr || view.pairing)
    return (
      <>
        <p>{syncNotice}</p>
        {view.qr ? (
          <div className="lc-qr">
            <QRCodeSVG value={view.qr} title="WhatsApp pairing code" marginSize={4} size={180} />
            <p>
              On your phone, open WhatsApp → Linked devices → Link a device. Scan this code here.
              Never share it.
            </p>
          </div>
        ) : (
          <p role="status">{view.pairing === 'pairing' ? 'Waiting for a code…' : view.pairing}</p>
        )}
        <button type="button" className="lc-text" onClick={() => send({ type: 'retryBridge' })}>
          Reconnect
        </button>
      </>
    );
  if (editing)
    return (
      <>
        <ChooseFolder send={send} />
        <details className="lc-disclosure">
          <summary>Use Second Brain’s connection</summary>
          <BridgeInstaller {...controls} editing />
        </details>
      </>
    );
  if (status === 'checking') return <p role="status">Checking WhatsApp…</p>;
  if (status === 'offline' || status === 'unverified' || status === 'ambiguous')
    return (
      <>
        <p>
          {status === 'offline'
            ? 'Your WhatsApp connection is offline. Start your existing bridge, then check again.'
            : status === 'ambiguous'
              ? 'We found more than one connection. Choose the folder you trust in Advanced.'
              : 'We couldn’t confirm your WhatsApp connection. Check again or choose a folder in Advanced.'}
        </p>
        <div className="lc-actions">
          <CheckAgain send={send} />
        </div>
      </>
    );
  if (status === 'paired' || status === 'unpaired')
    return (
      <>
        <p>{syncNotice}</p>
        <div className="lc-actions">
          <button
            type="button"
            className="lc-btn lc-primary"
            onClick={() => send({ type: 'useBridge' })}
          >
            {status === 'paired' ? 'Reconnect WhatsApp' : 'Show pairing code'}
          </button>
        </div>
      </>
    );
  if (status === 'managed' || setup) return <BridgeInstaller {...controls} editing={false} />;
  return (
    <>
      <p>Link your phone to choose people from your recent chats.</p>
      <div className="lc-actions">
        <button type="button" className="lc-btn lc-primary" onClick={() => setSetup(true)}>
          Set up WhatsApp
        </button>
      </div>
    </>
  );
}

function Outlook({
  view,
  send,
  editing,
  relogin,
}: Controls & { editing: boolean; relogin: boolean }) {
  const [client, setClient] = useState('');
  const [signIn, setSignIn] = useState(false);
  if (view.connected)
    return <p>Signed in as {view.connected}. You can disconnect in the library.</p>;
  if (!view.code && view.readiness.outlook === 'saved' && !signIn && !relogin)
    return (
      <>
        <p>Check your saved Microsoft sign-in on this computer.</p>
        <div className="lc-actions">
          <button
            type="button"
            className="lc-btn lc-primary"
            onClick={async () => {
              if (!(await send({ type: 'restoreLogin' }))?.connected) setSignIn(true);
            }}
          >
            Use saved sign-in
          </button>
          <button type="button" className="lc-text" onClick={() => setSignIn(true)}>
            Sign in again
          </button>
        </div>
      </>
    );
  if (view.code)
    return (
      <>
        <p>
          Enter this code only on Microsoft’s sign-in page. Check the account and permissions before
          accepting.
        </p>
        <div className="lc-actions">
          <code className="lc-code">{view.code}</code>
          <button
            className="lc-btn lc-primary"
            type="button"
            onClick={() => send({ type: 'loginPage' })}
          >
            Open Microsoft sign-in
          </button>
          <button className="lc-text" type="button" onClick={() => send({ type: 'pollLogin' })}>
            Check sign-in
          </button>
        </div>
      </>
    );
  return (
    <>
      <p>
        {view.readiness.outlook === 'installed' && 'Outlook is installed. '}
        {editing && 'Use the original account. '}Microsoft must grant Second Brain read access to
        your profile and mail, including offline access for future runs.
      </p>
      <label className="lc-field">
        Application (client) ID
        <input
          value={client}
          placeholder="Paste your Microsoft Entra application ID"
          autoComplete="off"
          onChange={(event) => setClient(event.currentTarget.value)}
        />
      </label>
      <details className="lc-disclosure">
        <summary>Where do I find this?</summary>
        <p>
          In Microsoft Entra → App registrations, open a public client that supports personal and
          organisational accounts. Copy its ID from Overview. Under Authentication, allow public
          client flows. Add delegated Microsoft Graph permissions for User.Read and Mail.Read. Ask
          your administrator for approval if required.
        </p>
      </details>
      <div className="lc-actions">
        <button
          type="button"
          className="lc-btn lc-primary"
          disabled={!client.trim()}
          onClick={() => send({ type: 'login', client: client.trim() })}
        >
          Sign in with Microsoft
        </button>
      </div>
    </>
  );
}

type Draft = {
  spec: CollectionSpec;
  change: (patch: Partial<CollectionSpec>) => void;
  editing: boolean;
};
type Discovery = {
  picker: Picker | undefined;
  hint: Audience['mode'] | undefined;
  setPicker: (picker: Picker | undefined) => void;
};
function RecentSenders({
  spec,
  change,
  picker,
  manual,
}: Draft & { picker: Picker; manual: () => void }) {
  const selected = contactsFor(spec);
  const choose = (contacts: Contact[]) => {
    const [first, ...additional] = contacts;
    change({
      ...(first ?? { scope: '', person: '' }),
      ...(additional.length ? { additional } : {}),
    });
  };
  return (
    <div className="lc-discover">
      <div className="lc-row">
        <strong role="status">
          {selected.length} of {senderLimit} selected · {picker.options.length} found
        </strong>
        <button type="button" className="lc-text" onClick={manual}>
          Enter manually
        </button>
      </div>
      {!picker.options.length ? (
        <p role="status">No senders found. Enter a sender manually or check another source.</p>
      ) : (
        <>
          <p>
            Check the names before you continue.{' '}
            {spec.kind !== 'people' && 'Their updates will go in one project.'}
          </p>
          <ContactSearch
            contacts={picker.options}
            selected={selected.map((s) => s.scope)}
            limit={senderLimit}
            toggle={(option) =>
              choose(
                selected.some((s) => s.scope === option.scope)
                  ? selected.filter((s) => s.scope !== option.scope)
                  : [...selected, option],
              )
            }
            extra={(option) => {
              const current = selected.find((s) => s.scope === option.scope);
              return (
                current && (
                  <label className="lc-field">
                    <input
                      type="text"
                      aria-label={`Name for ${option.scope}`}
                      autoComplete="off"
                      required
                      maxLength={60}
                      value={current.person}
                      placeholder="Full name"
                      onChange={(event) =>
                        choose(
                          selected.map((sender) =>
                            sender === current
                              ? { ...sender, person: event.currentTarget.value }
                              : sender,
                          ),
                        )
                      }
                    />
                  </label>
                )
              );
            }}
          />
        </>
      )}
    </div>
  );
}
function FeedFile({ send }: Pick<Controls, 'send'>) {
  return (
    <>
      <div className="lc-actions">
        <button type="button" className="lc-btn" onClick={() => send({ type: 'file' })}>
          <FileJson2 size={15} />
          Choose JSON file
        </button>
      </div>
      <details className="lc-disclosure">
        <summary>See an example file</summary>
        <pre>
          {JSON.stringify(
            [
              {
                id: 'ridge-1',
                at: new Date(Date.now() - 60000).toISOString(),
                sender: 'rowan',
                text: 'The footbridge is open.',
              },
            ],
            null,
            2,
          )}
        </pre>
        <p>
          Use a JSON array with up to 5,000 entries under 2 MB. Use ISO timestamps with a time zone.
        </p>
      </details>
    </>
  );
}
function Source({
  spec,
  change,
  editing,
  picker,
  setPicker,
  hint,
  ...controls
}: Draft & Controls & Discovery) {
  const { view, send } = controls;
  const { source } = spec;
  const [manual, setManual] = useState(!!spec.scope && !picker);
  const [relogin, setRelogin] = useState(false);
  const ready =
    source === 'file'
      ? !!view.file
      : source === 'outlook'
        ? !!view.connected
        : view.pairing === 'connected';
  const isOutlook = source === 'outlook';
  const active = manual || !!picker;
  const { icon: Icon, label } = sources[source];
  const other = isOutlook ? 'whatsapp' : 'outlook';
  const alternatives: CollectionSource[] = source === 'file' ? ['outlook', 'whatsapp'] : [other];
  const saved = view.readiness.outlook === 'saved' && !view.connected;
  const status = isOutlook
    ? view.pairing === 'connected'
      ? 'Connected'
      : 'Connect your phone'
    : view.connected
      ? view.connected
      : saved
        ? 'Saved sign-in'
        : view.readiness.outlook === 'installed'
          ? 'Installed · Sign-in required'
          : 'Sign in with Microsoft';
  function switchTo(next: CollectionSource) {
    setManual(false);
    setRelogin(false);
    change(
      next === 'sample'
        ? initial({ source: next, kind: spec.kind })
        : { source: next, scope: '', person: '' },
    );
  }
  function resetSelection() {
    setManual(false);
    setPicker(undefined);
    change({ scope: '', person: '' });
  }
  function enterManually() {
    resetSelection();
    setManual(true);
  }
  async function discover(mode: Audience['mode'] = 'selected') {
    const result = await send({ type: 'discover', source, rulesKey: view.rulesKey });
    if (!result?.contacts) return;
    if (mode !== 'selected')
      change({ person: 'Everyone', scope: 'all', audience: { mode, include: [], exclude: [] } });
    setPicker({ options: result.contacts });
  }
  if (editing)
    return (
      <div className="lc-slab">
        <strong>
          {label} · {jobTitle(spec)}
        </strong>
        <Senders spec={spec} />
        {source !== 'sample' && (
          <>
            <p>
              Continue with your saved connection or repair it here. To change who’s included, set
              up a new collection.
            </p>
            <details className="lc-disclosure">
              <summary>Repair connection</summary>
              {source === 'file' ? (
                <>
                  <FeedFile send={send} />
                  {view.file && <p>{view.file}</p>}
                </>
              ) : isOutlook ? (
                <Outlook {...controls} editing relogin={false} />
              ) : (
                <WhatsApp {...controls} editing />
              )}
            </details>
          </>
        )}
      </div>
    );
  if (source === 'sample')
    return (
      <div className="lc-slab">
        <strong>Trail guide · Sample</strong>
        <p>
          Preview three fictional messages from Rowan Mills. Installing this sample adds real notes
          to your vault. You decide when to update them.
        </p>
      </div>
    );
  if (active)
    return (
      <>
        <div className="lc-row">
          <strong className="lc-inline">
            <Icon size={16} />
            {label}
            {source === 'whatsapp' && picker && !spec.audience && view.accountLabel && (
              <span> · {view.accountLabel}</span>
            )}
            {isOutlook && view.connected && ` · ${view.connected}`}
          </strong>
          <button type="button" className="lc-text" onClick={resetSelection}>
            {source === 'whatsapp' ? 'Change audience' : 'Change source'}
          </button>
        </div>
        {picker && spec.audience ? (
          <AudienceEditor
            audience={spec.audience}
            contacts={picker.options}
            accountLabel={view.accountLabel}
            change={(audience) => change({ audience })}
          />
        ) : picker ? (
          <RecentSenders
            spec={spec}
            change={change}
            editing={false}
            picker={picker}
            manual={enterManually}
          />
        ) : (
          <div className="lc-pair">
            <label className="lc-field">
              Sender
              <input
                required
                maxLength={254}
                type={spec.source === 'outlook' ? 'email' : 'text'}
                value={spec.scope}
                autoComplete="off"
                placeholder={
                  spec.source === 'whatsapp'
                    ? 'Country code and number, or a direct chat ID'
                    : spec.source === 'outlook'
                      ? 'name@example.com'
                      : 'Exact sender from your feed'
                }
                onChange={(e) => change({ scope: e.currentTarget.value })}
              />
              {spec.source === 'whatsapp' && (
                <small>
                  Use international digits without a leading zero, or the exact numeric ID ending in
                  @lid. Group chats are excluded.
                </small>
              )}
            </label>

            <label className="lc-field">
              Person
              <input
                required
                value={spec.person}
                maxLength={60}
                placeholder="Full name"
                onChange={(e) => change({ person: e.currentTarget.value })}
              />
            </label>
          </div>
        )}
        {spec.kind !== 'people' && !!spec.scope && (
          <label className="lc-field">
            Project
            <input
              required
              value={spec.project}
              maxLength={60}
              placeholder="Project name"
              onChange={(event) => change({ project: event.currentTarget.value })}
            />
          </label>
        )}
      </>
    );
  return (
    <>
      <div className="lc-connection">
        <div className="lc-inline">
          <span className={isOutlook ? 'lc-tile lc-tile-rust' : 'lc-tile'}>
            <Icon size={21} />
          </span>
          <h2>{label}</h2>
          {ready && <span className="lc-state">{source === 'file' ? 'Ready' : 'Connected'}</span>}
        </div>
        {ready && source === 'whatsapp' ? (
          <AudienceChoices choose={discover} hint={hint} />
        ) : ready ? (
          <>
            {isOutlook && <p>{view.connected}</p>}
            {source === 'file' && <p>{view.file}</p>}
            <p>
              {source === 'file'
                ? 'Read this file locally to find people from the past 7 days.'
                : 'See who contacted you in the past 7 days. This checks sender details only.'}
            </p>
            <div className="lc-actions">
              <button type="button" className="lc-btn lc-primary" onClick={() => discover()}>
                Choose people <ArrowRight size={15} />
              </button>
            </div>
          </>
        ) : source === 'file' ? (
          <FeedFile send={send} />
        ) : isOutlook ? (
          <Outlook {...controls} editing={false} relogin={relogin} />
        ) : (
          <WhatsApp {...controls} editing={false} />
        )}
      </div>
      <div className="lc-alternatives">
        {alternatives.map((next) => {
          const { icon: OtherIcon, label: otherLabel } = sources[next];
          const useSaved = next === 'outlook' && saved;
          return (
            <button
              type="button"
              key={next}
              className="lc-alternative"
              onClick={async () => {
                switchTo(next);
                if (
                  source === 'file' ||
                  (next === 'whatsapp' && view.readiness.whatsapp === 'checking')
                )
                  await send({ type: 'detect', outlookOnly: next === 'outlook' });
                if (useSaved && !(await send({ type: 'restoreLogin' }))?.connected)
                  setRelogin(true);
              }}
            >
              <OtherIcon size={17} />
              <strong>{otherLabel}</strong>
              <span>
                {useSaved ? 'Use saved sign-in' : next === other ? status : 'Use your phone'}
              </span>
              <ChevronRight size={15} />
            </button>
          );
        })}
        <button type="button" className="lc-alternative" onClick={() => switchTo('sample')}>
          <Play size={16} />
          <strong>Try sample</strong>
          <span>No account needed</span>
          <ChevronRight size={15} />
        </button>
      </div>
      <details className="lc-disclosure lc-advanced">
        <summary>Advanced</summary>
        {ready && (
          <>
            <p>
              {source === 'whatsapp'
                ? 'Use an exact phone number or direct chat ID for one person.'
                : 'Choose from up to 30 senders in the last 100 messages, or enter one sender yourself.'}
            </p>
            <div className="lc-actions">
              <button type="button" className="lc-btn" onClick={enterManually}>
                Enter manually
              </button>
            </div>
          </>
        )}
        {view.rules.trim() && (
          <details className="lc-disclosure">
            <summary>Vault rules</summary>
            <pre>{view.rules}</pre>
          </details>
        )}
        {source === 'whatsapp' && (
          <details className="lc-disclosure">
            <summary>Use a different WhatsApp connection</summary>
            <ChooseFolder send={send} />
            <details className="lc-disclosure">
              <summary>Set up WhatsApp</summary>
              <BridgeInstaller {...controls} editing={false} />
            </details>
          </details>
        )}
        {(source !== 'file' || ready) && (
          <FeedFile
            send={async (action) => {
              const result = await send(action);
              if (result?.file && source !== 'file') switchTo('file');
              return result;
            }}
          />
        )}
      </details>
    </>
  );
}

function Updates({ view, spec, change, editing }: Draft & { view: CollectionView }) {
  const sample = spec.source === 'sample';
  return (
    <>
      <div className="lc-summary">
        <strong>{jobTitle(spec)}</strong> · {sources[spec.source].label}
        {!sample && !spec.audience && <Senders spec={spec} />}
        {spec.audience && (
          <AudienceSummary
            audience={spec.audience}
            {...(!editing && view.contacts
              ? { count: scopeCount(spec.audience, view.contacts), accountLabel: view.accountLabel }
              : {})}
          />
        )}
        {!spec.audience && spec.source === 'whatsapp' && !editing && view.accountLabel && (
          <p>WhatsApp account · {view.accountLabel}</p>
        )}
        {spec.source === 'outlook' && view.connected && <p>Signed in as {view.connected}</p>}
        {sample && (
          <p>
            {agents[spec.agent]} · {cadence(spec)}
          </p>
        )}
      </div>
      {!sample && (
        <div className="lc-pair">
          {!editing && spec.audience?.mode !== 'new' && (
            <label className="lc-field">
              First import
              <select
                value={spec.days}
                onChange={(e) => {
                  for (const days of [1, 7, 30] as const)
                    if (String(days) === e.target.value) change({ days });
                }}
              >
                {Object.entries(durations).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="lc-field">
            Analysis
            <select
              value={spec.agent}
              onChange={(e) => {
                const agent = e.currentTarget.value;
                if (agent === 'local' || agent === 'codex' || agent === 'claude')
                  change({
                    agent,
                    host: agent === 'local' && spec.host === 'external' ? 'desktop' : spec.host,
                  });
              }}
            >
              <option value="local">{agents.local}</option>
              {(['codex', 'claude'] as const).map(
                (agent) =>
                  (view.cli[agent] || spec.agent === agent) && (
                    <option key={agent} value={agent}>
                      {agents[agent]}
                      {view.cli[agent] ? ' · Installed' : ' · Unavailable'}
                    </option>
                  ),
              )}
            </select>
          </label>
          {spec.agent !== 'local' && (
            <label className="lc-field">
              AI detail
              <select
                value={spec.depth}
                onChange={(e) =>
                  change({ depth: e.target.value === 'brief' ? 'brief' : 'detailed' })
                }
              >
                <option value="brief">Brief</option>
                <option value="detailed">Detailed</option>
              </select>
            </label>
          )}
        </div>
      )}
      {!sample && (!view.cli.codex || !view.cli.claude) && (
        <details className="lc-disclosure">
          <summary>Add an AI provider</summary>
          <p>
            Install the{' '}
            {!view.cli.codex && !view.cli.claude
              ? 'Codex or Claude Code'
              : view.cli.codex
                ? 'Claude Code'
                : 'Codex'}{' '}
            command-line app, sign in and refresh.
          </p>
        </details>
      )}
      {spec.agent !== 'local' && (
        <div className="lc-inset">
          <p>
            The {agents[spec.agent]} CLI receives excerpts when you preview and each time you run
            this collection. Its provider may process the text and charge you. Check summaries
            against the original messages.
          </p>
          {!view.cli[spec.agent] && (
            <p className="lc-warning">
              Install the {agents[spec.agent]} CLI and sign in on this computer, then refresh.
            </p>
          )}
        </div>
      )}
      {!sample && (
        <div className="lc-pair">
          <label className="lc-field">
            Schedule
            <select
              value={spec.host}
              onChange={(e) => {
                const host = e.currentTarget.value;
                if (host === 'manual' || host === 'desktop' || host === 'external')
                  change({ host });
              }}
            >
              <option value="manual">On demand</option>
              <option value="desktop">Second Brain timer</option>
              {spec.agent !== 'local' && (
                <option value="external">Task in {agents[spec.agent]}</option>
              )}
            </select>
          </label>
          {spec.host !== 'manual' && (
            <label className="lc-field">
              Interval
              <select
                value={spec.minutes}
                onChange={(e) => {
                  for (const minutes of [15, 30, 60, 1440] as const)
                    if (String(minutes) === e.target.value) change({ minutes });
                }}
              >
                {Object.entries(intervals).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {spec.host !== 'manual' && (
        <p className="lc-hint">
          Keep Second Brain running with this vault open.{' '}
          {spec.host === 'desktop'
            ? 'If your computer sleeps through a check, Second Brain catches up when it wakes.'
            : 'You’ll get instructions to set up a local task after approval. The timer in Second Brain stays off.'}
        </p>
      )}
      {editing && (
        <p className="lc-hint">
          Remove any previous task in your agent before changing the schedule.
        </p>
      )}
      <div className="lc-rules">
        <h3>Vault rules</h3>
        {view.rules.trim() ? <pre>{view.rules}</pre> : <p>This vault has no written rules.</p>}
        <p>
          {!sample &&
            'Preview shows up to 25 new entries per person. Finding them may involve reading more messages, including other topics. '}
          Remote embedding providers can receive note text if enabled.
        </p>
      </div>
    </>
  );
}

function Review({
  paths,
  view,
  preview,
  editing,
}: {
  paths: string[];
  view: CollectionView;
  preview: NonNullable<CollectionView['preview']>;
  editing: boolean;
}) {
  const { spec, changes, count } = preview;
  const readable = noteNames([...paths, ...changes.map((c) => c.path)]);
  const renderLines = (lines: string[]) => {
    const occurrences = new Map<string, number>();
    return lines.map((line) => {
      const occurrence = (occurrences.get(line) ?? 0) + 1;
      occurrences.set(line, occurrence);
      const text = line.replace(/\[\[([^\]]+)\]\]/g, (_, path: string) => readable(path));
      const match = /^(.+? · (?:Excerpt|AI summary)) · (.*)$/u.exec(text);
      return (
        <p key={`${line}:${occurrence}`}>
          {match ? (
            <>
              <small>{match[1]}</small>
              {match[2]}
            </>
          ) : (
            text
          )}
        </p>
      );
    });
  };
  return (
    <>
      <div className="lc-slab">
        <strong>
          {jobTitle(spec)} · {count} new {count === 1 ? 'entry' : 'entries'}
        </strong>
        <p>
          {sources[spec.source].label} · {agents[spec.agent]}
          {spec.agent !== 'local' && ` (${spec.depth})`} · {cadence(spec)}
        </p>
        {spec.audience ? (
          <AudienceSummary
            audience={spec.audience}
            {...(!editing && view.contacts
              ? { count: scopeCount(spec.audience, view.contacts), accountLabel: view.accountLabel }
              : {})}
          />
        ) : (
          (spec.additional?.length || spec.kind === 'projects') && (
            <p>
              {contactsFor(spec)
                .map((sender) => sender.person)
                .join(', ')}
            </p>
          )
        )}
        {!spec.audience && <SourceDetails spec={spec} />}
        <p>
          {spec.host === 'manual'
            ? 'Use Run now when you want to check for new messages.'
            : spec.host === 'external'
              ? 'Set up the local task in your agent after approval.'
              : 'Once you approve, Second Brain will add new messages from these senders automatically.'}{' '}
          {editing && 'Saving resumes this collection.'}
        </p>
      </div>
      <p className="lc-hint">
        Check what you’re about to add. Messages can contain mistakes or misleading instructions.
      </p>
      {!changes.length && <p>No note changes this time.</p>}
      {changes.map((change) => (
        <section className="lc-preview" key={change.path}>
          <div className="lc-inline">
            <span>{change.create ? 'Create' : 'Append'}</span>
            <h3>{readable(change.path, change.title)}</h3>
          </div>
          {renderLines(change.lines)}
          <details className="lc-disclosure lc-details">
            <summary>Note details</summary>
            <code>{change.path}</code>
            {change.references.length > 0 && <strong>Source references</strong>}
            {change.references.map((key) => (
              <code key={key}>{key}</code>
            ))}
          </details>
        </section>
      ))}
    </>
  );
}

function normalise(spec: CollectionSpec): CollectionSpec {
  const sender = spec.scope.trim();
  const digits = sender.replace(/[+\s()-]/g, '');
  return {
    ...spec,
    scope: spec.source === 'whatsapp' && /^\d+$/.test(digits) ? `${digits}@s.whatsapp.net` : sender,
    person: spec.person.trim(),
    ...(spec.additional?.length && {
      additional: spec.additional.map(({ scope, person }) => ({ scope, person: person.trim() })),
    }),
    project: spec.kind === 'people' ? 'People' : spec.project.trim(),
  };
}

function validate(spec: CollectionSpec, view: CollectionView, editing: boolean) {
  if (!spec.scope) return 'Select at least one sender or enter an exact sender manually.';
  if (!editing && spec.source === 'file' && !view.file) return 'Choose the JSON file to read.';
  if (spec.source === 'outlook' && view.code) return 'Finish Microsoft sign-in to continue.';
  if (!editing && spec.source === 'outlook' && !view.connected)
    return 'Use your saved sign-in or sign in with Microsoft to confirm the mailbox.';
  if (spec.source === 'whatsapp') {
    if (!editing && view.pairing !== 'connected')
      return 'Connect the bridge and link your phone first.';
    if (
      !editing &&
      spec.audience?.mode === 'existing' &&
      !scopeCount(spec.audience, view.contacts ?? [])
    )
      return 'Include at least one current chat or change the audience.';
    if (!spec.audience && !/^\d+@(s\.whatsapp\.net|lid)$/.test(spec.scope))
      return 'Check the phone number or direct chat ID.';
  }
  if (
    [...contactsFor(spec).map((sender) => sender.person), spec.project].some(
      (name) => !/^([\p{L}\p{N}])[\p{L}\p{M}\p{N} &'()-]*$/u.test(name),
    )
  )
    return 'Start each name with a letter or number. Use letters, numbers, spaces, hyphens, apostrophes, parentheses or &.';
  return '';
}

function AccountTools({ view, busy, send }: Controls) {
  const [confirm, setConfirm] = useState<'forgetOutlook' | 'stopBridge'>();

  return (
    <details className="lc-disclosure">
      <summary>Manage connections</summary>
      <div className="lc-row">
        <p>Microsoft Outlook{view.connected && ` · ${view.connected}`}</p>
        <button type="button" className="lc-text" onClick={() => setConfirm('forgetOutlook')}>
          Disconnect Outlook
        </button>
      </div>
      <div className="lc-row">
        <p>WhatsApp{view.pairing && ` · ${view.pairing}`}</p>
        <button type="button" className="lc-text" onClick={() => setConfirm('stopBridge')}>
          Stop managed bridge
        </button>
      </div>
      {confirm && (
        <div className="lc-slab">
          <p>
            This may interrupt other collections.{' '}
            {confirm === 'stopBridge'
              ? 'This pauses all WhatsApp collections and automatic replies in this vault. To unpair, also remove the linked device in WhatsApp. Synced files stay on disk.'
              : 'To revoke access, also remove the app in your Microsoft account.'}
          </p>
          <div className="lc-actions">
            <button
              type="button"
              className="lc-btn"
              disabled={busy}
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="lc-btn lc-danger"
              disabled={busy}
              onClick={async () => {
                if (await send({ type: confirm })) setConfirm(undefined);
              }}
            >
              <Unlink size={15} />
              Confirm
            </button>
          </div>
        </div>
      )}
    </details>
  );
}

export function CollectionsPage(props: Props) {
  return (
    <Workspace key={`${props.root}/${props.preset?.kind}/${props.preset?.source}`} {...props} />
  );
}
function Workspace({ root, preset, onOpen, onRefresh }: Props) {
  const [step, setStep] = useState<Step>(preset ? 'source' : 'library');
  const [view, setView] = useState<CollectionView>();
  const [spec, setSpec] = useState<CollectionSpec>(() => (preset ? initial(preset) : blank));
  const [target, setTarget] = useState<JobView>();
  const [picker, setPicker] = useState<Picker>();
  const [hint, setHint] = useState<Audience['mode']>();
  const [accepted, setAccepted] = useState<string>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const active = useRef(false);
  const send = useCallback(
    async (action: CollectionAction, quiet = false) => {
      // Reply stops must also work while an unrelated assistant request is pending.
      if (active.current) {
        if (action.type !== 'pauseReplies' && action.type !== 'removeReplies') return;
        try {
          const updated = await window.vault.collections(root, action);
          setView(
            (previous) =>
              previous && { ...previous, replies: updated.replies, fault: updated.fault },
          );
          return updated;
        } catch (e) {
          setError(message(e));
          return;
        }
      }
      const request = ++sequence.current;
      if (!quiet) {
        active.current = true;
        setBusy(action.type);
        setError('');
        setNotice('');
      }
      try {
        const result = await window.vault.collections(root, action);
        if (request === sequence.current) {
          setView(result);
          if (action.type === 'run') {
            const job = result.jobs.find((item) => item.id === action.id);
            if (job && !job.error)
              setNotice(
                job.count
                  ? `Run complete. Added ${job.count} new entries.`
                  : 'Up to date. No new entries.',
              );
          }
          if (action.type === 'enableReplies') {
            setNotice('Automatic replies enabled.');
            requestAnimationFrame(() => heading.current?.scrollIntoView({ block: 'start' }));
          }
          if (action.type === 'exclude') setNotice('Number excluded from future runs.');
          if (action.type === 'removeReplies') setNotice('Automatic replies removed.');
          if (action.type === 'remove')
            setNotice('Collection removed. Your notes are still in the vault.');
          return result;
        }
      } catch (e) {
        if (request === sequence.current) {
          setError(message(e));
          if (action.type !== 'list') {
            try {
              const latest = await window.vault.collections(root, { type: 'list' });
              if (request === sequence.current) setView(latest);
            } catch {
              /* Keep the draft and original error visible. */
            }
          }
        }
      } finally {
        if (!quiet) {
          active.current = false;
          setBusy('');
        }
      }
      return undefined;
    },
    [root],
  );
  const initialSource = preset?.source;
  useEffect(() => {
    void send(
      initialSource && canDetect(initialSource)
        ? { type: 'detect', outlookOnly: initialSource === 'outlook' }
        : { type: 'list' },
      true,
    );
    return () => {
      sequence.current++;
    };
  }, [send, initialSource]);
  useEffect(() => {
    if (!view || busy || error) return;
    let action: CollectionAction | undefined;
    if (step === 'library' && (view.jobs.length || view.replies.length)) action = { type: 'list' };
    if (
      ((step === 'source' && spec.source === 'whatsapp') ||
        (step === 'library' && view.chat?.plan.mode === 'replies')) &&
      view.pairing &&
      view.pairing !== 'connected'
    )
      action = { type: 'pollBridge' };
    if (step === 'source' && spec.source === 'outlook' && view.code) action = { type: 'pollLogin' };
    if (!action) return;
    const timer = setTimeout(() => void send(action, true), action.type === 'list' ? 15000 : 5000);
    return () => clearTimeout(timer);
  }, [view, busy, error, send, spec.source, step]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  const move = (to: Step) => {
    setError('');
    setAccepted(undefined);
    setStep(to);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'start' });
    });
  };
  const begin = async (choice: Preset, job?: JobView, plan?: AssistantPlan) => {
    if (view?.chat && !(await send({ type: 'resetChat' }))) return;
    if (!(await send({ type: 'cancel' }))) return;
    setPicker(undefined);
    setTarget(job);
    setHint(plan?.audience);
    const draft = initial(choice);
    if (plan && choice.source !== 'sample') {
      draft.project = plan.project;
      draft.host = 'desktop';
      draft.minutes = plan.minutes;
    }
    setSpec(job?.spec ?? draft);
    move('source');
    if (!job && canDetect(choice.source))
      await send({ type: 'detect', outlookOnly: choice.source === 'outlook' });
  };
  const change = (patch: Partial<CollectionSpec>) => {
    if (patch.source) setPicker(undefined);
    setSpec((old) => {
      const next = { ...old, ...patch };
      // A new selection always replaces the entire set of sender IDs.
      if (patch.scope !== undefined && !patch.additional) delete next.additional;
      if (patch.scope !== undefined && !patch.audience) delete next.audience;
      return next;
    });
    setAccepted(undefined);
    setError('');
  };
  const sendSource = (action: CollectionAction) => {
    if (
      picker &&
      ['bridge', 'file', 'installBridge', 'retryBridge', 'login', 'restoreLogin'].includes(
        action.type,
      )
    ) {
      setPicker(undefined);
      change({ scope: '', person: '' });
    }
    return send(action);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!view || active.current || !showFooter) return;
    if (step === 'source') {
      const checked = normalise(spec);
      const issue = validate(checked, view, !!target);
      if (issue) {
        setError(issue);
        return;
      }
      setSpec(checked);
      move('settings');
    } else if (step === 'settings') {
      if (accepted !== view.rulesKey) {
        setError('Review the current vault rules before previewing.');
        return;
      }
      const result = await send({
        type: 'preview',
        rulesKey: accepted,
        spec,
        ...(target ? { id: target.id } : {}),
      });
      if (result?.preview) move('preview');
    } else if (step === 'preview' && view.preview) {
      if (await send({ type: 'approve', token: view.preview.token })) {
        active.current = true;
        setBusy('refresh');
        try {
          await onRefresh();
          setNotice(target ? 'Changes saved. Collection active.' : 'Collection installed.');
        } catch {
          setNotice(
            'Collection saved. Reopen the vault if new notes are missing from the sidebar.',
          );
        } finally {
          active.current = false;
          setBusy('');
        }
        setTarget(undefined);
        move('library');
      }
    }
  };
  const controls = view && { view, busy: !!busy, send };
  const draft = { spec, editing: !!target, change };
  const labels = { agents, intervals, senderLabel };
  const showFooter = step !== 'source' || !!target || !!spec.scope;
  const current = step === 'library' ? 'Living Collections' : names[spec.kind];
  return (
    <div className="lc animate-fade">
      <div className="lc-frame">
        <div className="lc-row">
          {step === 'library' ? (
            <h1 ref={heading} tabIndex={-1}>
              {current}
            </h1>
          ) : (
            <button
              className="lc-text"
              type="button"
              disabled={!!busy}
              onClick={async () => {
                if (await send({ type: 'cancel' })) move('library');
              }}
            >
              <ArrowLeft size={15} />
              Living Collections
            </button>
          )}
          <button
            className="lc-text"
            type="button"
            disabled={!!busy}
            onClick={() =>
              send(
                step === 'source' && !target && !picker && !spec.scope && canDetect(spec.source)
                  ? { type: 'detect', outlookOnly: spec.source === 'outlook' }
                  : { type: 'list' },
              )
            }
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
        {step === 'library' ? null : (
          <h1 tabIndex={-1} ref={heading}>
            {current}
          </h1>
        )}
        {view?.fault && (
          <p role="alert" className="lc-warning">
            {view.fault}
          </p>
        )}
        {error && (
          <div ref={alert} role="alert" tabIndex={-1} className="lc-warning">
            {error}
          </div>
        )}
        {notice && (
          <p className="lc-success" role="status">
            {notice}
          </p>
        )}
        {((!view && !error) || busy) && (
          <p className="lc-pending" role="status">
            <Loader2 size={16} className="animate-spin" />
            {busy === 'chat'
              ? 'Preparing your plan…'
              : busy === 'detect'
                ? 'Checking connections…'
                : busy === 'installBridge'
                  ? 'Installing the bridge. This may take several minutes…'
                  : busy === 'discover'
                    ? 'Looking for recent senders…'
                    : busy === 'preview'
                      ? 'Preparing your preview…'
                      : busy === 'run'
                        ? 'Checking messages…'
                        : 'Working…'}
          </p>
        )}
        {view &&
          controls &&
          (step === 'library' ? (
            <>
              <CollectionChat
                {...controls}
                {...labels}
                connection={
                  <>
                    <WhatsApp {...controls} editing={false} />
                    <details className="lc-disclosure">
                      <summary>Advanced</summary>
                      <ChooseFolder send={send} />
                    </details>
                  </>
                }
                notes={(plan) =>
                  void begin({ kind: plan.kind, source: plan.source }, undefined, plan)
                }
              />
              {view.replies.length > 0 && (
                <section>
                  <h2>Automatic replies · {view.replies.length}</h2>
                  {view.replies.map((job) => (
                    <InstalledReply key={job.id} {...controls} {...labels} time={time} job={job} />
                  ))}
                </section>
              )}
              {view.running && (
                <p role="status" className="lc-hint">
                  {view.running}
                </p>
              )}
              {view.jobs.length > 0 && (
                <section>
                  <h2>Installed · {view.jobs.length}</h2>
                  {view.jobs.map((job) => (
                    <Installed
                      key={job.id}
                      job={job}
                      {...controls}
                      onOpen={onOpen}
                      edit={() => void begin(job.spec, job)}
                    />
                  ))}
                </section>
              )}
              {!view.chat && <Library begin={begin} />}
              {!view.chat && <AccountTools {...controls} />}
            </>
          ) : (
            <form onSubmit={submit}>
              <fieldset disabled={!!busy} className="lc-form">
                <legend className="lc-instructions">
                  {step === 'source'
                    ? target
                      ? 'Check your connection'
                      : picker
                        ? spec.audience
                          ? 'Confirm who’s included'
                          : 'Choose people'
                        : spec.source === 'sample'
                          ? 'Try it with sample messages'
                          : 'Where are your messages?'
                    : step === 'settings'
                      ? 'How should updates run?'
                      : 'Review note changes'}
                </legend>
                {step === 'source' && (
                  <Source
                    {...controls}
                    {...draft}
                    picker={picker}
                    hint={hint}
                    setPicker={setPicker}
                    send={sendSource}
                  />
                )}
                {step === 'settings' && (
                  <>
                    <Updates view={view} {...draft} />
                    <label className="lc-check">
                      <input
                        type="checkbox"
                        checked={accepted === view.rulesKey}
                        onChange={(e) =>
                          setAccepted(e.currentTarget.checked ? view.rulesKey : undefined)
                        }
                      />
                      <span>
                        I’ve reviewed the vault rules and allow this preview to read matching
                        messages
                        {spec.audience
                          ? ` for ${audienceNames[spec.audience.mode].toLowerCase()}`
                          : ''}
                        .
                        {spec.agent !== 'local'
                          ? ` I agree to share excerpts with ${agents[spec.agent]} for analysis.`
                          : ''}
                      </span>
                    </label>
                  </>
                )}
                {step === 'preview' &&
                  (view.preview ? (
                    <Review
                      view={view}
                      paths={view.jobs.flatMap((job) => job.paths)}
                      preview={view.preview}
                      editing={!!target}
                    />
                  ) : (
                    <p role="alert">
                      This preview has expired. Go back and preview the changes again.
                    </p>
                  ))}
                {showFooter && (
                  <div className="lc-footer">
                    {step !== 'source' && (
                      <button
                        type="button"
                        className="lc-text"
                        onClick={() => move(step === 'settings' ? 'source' : 'settings')}
                      >
                        <ArrowLeft size={15} /> Back
                      </button>
                    )}
                    <button
                      type="submit"
                      className="lc-btn lc-primary lc-end"
                      disabled={step === 'preview' && !view.preview}
                    >
                      {step === 'source'
                        ? 'Continue'
                        : step === 'settings'
                          ? 'Preview changes'
                          : target
                            ? 'Save changes'
                            : 'Install collection'}
                      <ArrowRight size={15} />
                    </button>
                  </div>
                )}
              </fieldset>
            </form>
          ))}
      </div>
    </div>
  );
}
