import type { CollectionSource, CollectionSpec } from '@brain/core';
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
const steps = { source: 'Source', settings: 'Updates', preview: 'Review' };
const sourceKeys: CollectionSource[] = ['whatsapp', 'outlook', 'file', 'sample'];
type Contact = Pick<CollectionSpec, 'scope' | 'person'>;
type Picker = { options: Contact[]; manual: Contact };
const senderLimit = 8;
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
  const people = spec.additional?.length ? `${1 + spec.additional.length} people` : spec.person;
  if (spec.kind === 'people') return people;
  return spec.kind === 'projects' ? spec.project : `${people} · ${spec.project}`;
}
function Senders({ spec }: { spec: CollectionSpec }) {
  return (
    <ul className="lc-senders" aria-label="Selected senders">
      {contactsFor(spec).map(({ scope, person }) => (
        <li key={scope}>
          <strong>
            <bdi>{person}</bdi>
          </strong>
          <bdi>{scope}</bdi>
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
      <Senders spec={spec} />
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
        <ShieldCheck size={16} /> Choose up to {senderLimit} senders from WhatsApp, Outlook or a
        JSON feed. Review the changes before installing.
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
        {spec.kind === 'projects' && !spec.additional?.length && <>{spec.person} · </>}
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
      {job.paths.length > 0 && (
        <div className="lc-links">
          {job.paths.map((path) => (
            <button key={path} className="lc-text" type="button" onClick={() => onOpen(path)}>
              {path.startsWith('People/') ? <UsersRound size={14} /> : <FolderTree size={14} />}
              {readable(path)}
            </button>
          ))}
        </div>
      )}
      <SourceDetails spec={spec} paths={job.paths} />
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
            disabled={busy || running}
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
            disabled={busy || running}
            onClick={() => setRemoving(true)}
          >
            Remove
          </button>
        </div>
      )}
    </article>
  );
}

function WhatsApp({ view, send, busy, editing }: Controls & { editing: boolean }) {
  const [allow, setAllow] = useState(false);
  return (
    <div className="lc-slab">
      <strong>WhatsApp MCP bridge</strong>
      <p>
        Use a running verygoodplugins bridge on port 8080 or build one here with Git, Go 1.26+ and a
        C compiler. This unofficial bridge can access your account and stores synced chats locally,
        including other senders. Only selected direct chats contribute to your notes.
      </p>
      <div className="lc-actions">
        <button
          type="button"
          className="lc-btn"
          disabled={busy}
          onClick={() => send({ type: 'bridge' })}
        >
          <FolderOpen size={15} />
          Choose bridge folder
        </button>
        <button
          type="button"
          className="lc-btn"
          disabled={busy}
          onClick={() => setAllow(!allow)}
          aria-expanded={allow}
        >
          Set up a new bridge
        </button>
      </div>
      {allow && (
        <div className="lc-inset">
          <p>
            Install the third-party software and start syncing on this computer. To revoke access
            later, unlink the device in WhatsApp.
          </p>
          <button
            type="button"
            className="lc-btn"
            disabled={busy}
            onClick={() => {
              setAllow(false);
              void send({ type: 'installBridge' });
            }}
          >
            Install and start bridge
          </button>
        </div>
      )}
      {view.qr && (
        <div className="lc-qr">
          <QRCodeSVG value={view.qr} title="WhatsApp pairing code" marginSize={4} size={196} />
          <p>
            On your phone, open WhatsApp → Linked devices → Link a device. Scan this code here.
            Never share it.
          </p>
        </div>
      )}
      {view.pairing ? (
        <div className="lc-actions">
          <strong role="status">
            {view.pairing === 'connected' ? 'WhatsApp connected' : view.pairing}
          </strong>
          {view.pairing !== 'connected' && (
            <button
              type="button"
              className="lc-text"
              disabled={busy}
              onClick={() => send({ type: 'retryBridge' })}
            >
              Reconnect
            </button>
          )}
        </div>
      ) : (
        <p>
          {editing
            ? 'Keep the saved bridge or select its folder to reconnect.'
            : 'Select the whatsapp-bridge folder containing the store directory.'}
        </p>
      )}
    </div>
  );
}

function Outlook({ view, busy, send }: Controls) {
  const [client, setClient] = useState('');
  return (
    <div className="lc-slab">
      <strong>Microsoft Outlook</strong>
      {view.connected ? (
        <p>Signed in as {view.connected}. To change accounts, disconnect from the library.</p>
      ) : view.code ? (
        <>
          <p>
            Use this code on Microsoft’s sign-in page only. Check the account and permissions before
            you accept.
          </p>
          <div className="lc-actions">
            <code className="lc-code">{view.code}</code>
            <button
              className="lc-btn"
              type="button"
              disabled={busy}
              onClick={() => send({ type: 'loginPage' })}
            >
              Open Microsoft sign-in
            </button>
            <button
              className="lc-text"
              type="button"
              disabled={busy}
              onClick={() => send({ type: 'pollLogin' })}
            >
              Check sign-in
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Grant read access to your profile and mail, with offline access for later runs. This
            collection reads matching Inbox subjects and short previews.
          </p>
          <button
            className="lc-btn"
            type="button"
            disabled={busy}
            onClick={() => send({ type: 'restoreLogin' })}
          >
            Use saved sign-in
          </button>
          <details className="lc-disclosure">
            <summary>Find or register an application</summary>
            <p>
              In Microsoft Entra → App registrations, use a public client that supports personal and
              organisational accounts. Under Authentication, allow public client flows. Add
              delegated Microsoft Graph permissions for User.Read and Mail.Read. Ask your
              administrator for approval if required.
            </p>
          </details>
          <label className="lc-field">
            Application (client) ID
            <input
              value={client}
              placeholder="Paste the ID from the Overview page"
              autoComplete="off"
              onChange={(e) => setClient(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={busy || !client.trim()}
            className="lc-btn"
            onClick={() => send({ type: 'login', client: client.trim() })}
          >
            Sign in with Microsoft
          </button>
        </>
      )}
    </div>
  );
}

type Draft = {
  spec: CollectionSpec;
  change: (patch: Partial<CollectionSpec>) => void;
  editing: boolean;
};
type Discovery = {
  picker: Picker | undefined;
  setPicker: (picker: Picker | undefined) => void;
};
function RecentSenders({
  spec,
  change,
  view,
  send,
  busy,
  picker,
  setPicker,
}: Draft & Controls & Discovery) {
  const { source, scope, person } = spec;
  if (source === 'sample') return null;
  const ready =
    source === 'file'
      ? view.file
      : source === 'outlook'
        ? view.connected
        : view.pairing === 'connected';
  const selected = contactsFor(spec);
  const choose = (contacts: Contact[]) => {
    const [first, ...additional] = contacts;
    change({
      ...(first ?? { scope: '', person: '' }),
      ...(additional.length ? { additional } : {}),
    });
  };
  if (!picker)
    return (
      <div className="lc-discover">
        <div className="lc-row">
          <strong>Enter a sender below or choose several</strong>
          <button
            type="button"
            className="lc-btn"
            disabled={busy || !ready}
            onClick={async () => {
              const result = await send({ type: 'discover', source, rulesKey: view.rulesKey });
              if (result?.contacts) {
                setPicker({ options: result.contacts, manual: { scope, person } });
                choose([]);
              }
            }}
          >
            <UsersRound size={15} /> Find recent senders
          </button>
        </div>
        <p>
          Find up to 30 senders from the last 100 messages you received in the past 7 days.{' '}
          {source === 'file'
            ? 'This parses the selected JSON file locally.'
            : 'This step reads sender details from headers only.'}
        </p>
        {view.rules.trim() && (
          <details className="lc-disclosure">
            <summary>Vault rules</summary>
            <pre>{view.rules}</pre>
          </details>
        )}
      </div>
    );
  return (
    <div className="lc-discover">
      <div className="lc-row">
        <strong role="status">
          {selected.length} of {senderLimit} selected · {picker.options.length} found
        </strong>
        <button
          type="button"
          className="lc-text"
          onClick={() => {
            change(picker.manual);
            setPicker(undefined);
          }}
        >
          Enter manually
        </button>
      </div>
      {!picker.options.length ? (
        <p role="status">
          No recent senders found. Enter a sender manually or check another source.
        </p>
      ) : (
        <>
          <p>
            Check the IDs and edit each selected name.{' '}
            {spec.kind !== 'people' && 'Everyone selected will share the project below.'}
          </p>
          <ul className="lc-contacts" aria-label="Recent senders">
            {picker.options.map((option) => {
              const current = selected.find((sender) => sender.scope === option.scope);
              return (
                <li key={option.scope}>
                  <label className="lc-check">
                    <input
                      type="checkbox"
                      aria-label={`Select ${option.scope}`}
                      checked={!!current}
                      disabled={!current && selected.length >= senderLimit}
                      onChange={() =>
                        choose(
                          current
                            ? selected.filter((sender) => sender !== current)
                            : [...selected, option],
                        )
                      }
                    />
                    <span>
                      <strong>
                        <bdi>{option.person || 'Unnamed sender'}</bdi>
                      </strong>
                      <bdi>{option.scope}</bdi>
                    </span>
                  </label>
                  {current && (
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
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
function Source({
  spec,
  change,
  editing,
  picker,
  setPicker,
  ...controls
}: Draft & Controls & Discovery) {
  const { view, busy, send } = controls;
  const sample = spec.source === 'sample';
  return (
    <>
      {!editing && (
        <fieldset className="lc-options" aria-label="Source">
          {sourceKeys.map((key) => {
            const { icon: Icon, label } = sources[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={spec.source === key}
                onClick={() => {
                  if (key === spec.source) return;
                  change(
                    sample || key === 'sample'
                      ? initial({ kind: spec.kind, source: key })
                      : { source: key, scope: '', person: '' },
                  );
                }}
              >
                <Icon size={16} />
                {label}
              </button>
            );
          })}
        </fieldset>
      )}
      {editing && (
        <div className="lc-slab">
          <strong>{sources[spec.source].label}</strong>
          <Senders spec={spec} />
          <p>Install another collection to change senders or destination.</p>
        </div>
      )}
      {sample && (
        <div className="lc-slab">
          <strong>Trail guide · Sample data</strong>
          <p>
            Try three fictional messages from Rowan Mills. You don’t need an account. Installing the
            sample adds real notes to this vault. You decide when to run it.
          </p>
        </div>
      )}
      {spec.source === 'outlook' && <Outlook {...controls} />}
      {spec.source === 'whatsapp' && <WhatsApp {...controls} editing={editing} />}
      {spec.source === 'file' && (
        <div className="lc-slab">
          <strong>Local JSON feed</strong>
          <p>
            Choose a JSON file with a stable ID, timestamp, sender and text for each message. Keep
            it available for future runs.
          </p>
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
              Use a JSON array with up to 5,000 entries under 2 MB. Use ISO timestamps with a time
              zone.
            </p>
          </details>
          <div className="lc-actions">
            <button
              type="button"
              className="lc-btn"
              disabled={busy}
              onClick={() => send({ type: 'file' })}
            >
              <FolderOpen size={15} />
              Choose file
            </button>
            <span>{view.file || (editing ? 'Use saved file' : '')}</span>
          </div>
        </div>
      )}
      {!editing && (
        <RecentSenders
          {...controls}
          spec={spec}
          change={change}
          editing={editing}
          picker={picker}
          setPicker={setPicker}
        />
      )}
      {!sample && !editing && !picker && (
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
      )}
      <div className="lc-pair">
        {!editing && !picker && (
          <label className="lc-field">
            Person
            <input
              required
              value={spec.person}
              maxLength={60}
              readOnly={editing || sample}
              placeholder="Full name"
              onChange={(e) => change({ person: e.currentTarget.value })}
            />
          </label>
        )}
        {spec.kind !== 'people' && (
          <label className="lc-field">
            Project
            <input
              required
              value={spec.project}
              maxLength={60}
              readOnly={editing || sample}
              placeholder="Project name"
              onChange={(e) => change({ project: e.currentTarget.value })}
            />
          </label>
        )}
      </div>
      {!sample && !editing && (
        <p className="lc-hint">
          Verify each sender’s identity before continuing. Separate identifiers keep people with the
          same name apart.
        </p>
      )}
    </>
  );
}

function Updates({ view, spec, change, editing }: Draft & { view: CollectionView }) {
  const sample = spec.source === 'sample';
  return (
    <>
      <div className="lc-slab">
        <strong>{jobTitle(spec)}</strong>
        <p>{sources[spec.source].label}</p>
        <Senders spec={spec} />
        {spec.source === 'outlook' && view.connected && <p>Signed in as {view.connected}</p>}
        {sample && (
          <p>
            {agents[spec.agent]} · {cadence(spec)}
          </p>
        )}
      </div>
      {!sample && (
        <div className="lc-pair">
          {!editing && (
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
              {Object.entries(agents).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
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
          You’ll see up to 25 new entries per sender. The connector may read more to find them. This
          includes messages about other topics. If you use remote embeddings, your provider can
          receive the text of these notes.
        </p>
      </div>
    </>
  );
}

function Review({
  paths,
  preview,
  editing,
}: {
  paths: string[];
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
        {(spec.additional?.length || spec.kind === 'projects') && (
          <p>
            {contactsFor(spec)
              .map((sender) => sender.person)
              .join(', ')}
          </p>
        )}
        <SourceDetails spec={spec} />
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
    if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(spec.scope))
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
              ? 'This pauses all WhatsApp collections in this vault. To unpair, also remove the linked device in WhatsApp. Synced files stay on disk.'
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
      if (active.current) return;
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
  useEffect(() => {
    void send({ type: 'list' }, true);
    return () => {
      sequence.current++;
    };
  }, [send]);
  useEffect(() => {
    if (!view || busy || error) return;
    let action: CollectionAction | undefined;
    if (step === 'library' && view.jobs.length) action = { type: 'list' };
    if (
      step === 'source' &&
      spec.source === 'whatsapp' &&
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
  const begin = async (choice: Preset, job?: JobView) => {
    if (!(await send({ type: 'cancel' }))) return;
    setPicker(undefined);
    setTarget(job);
    setSpec(job?.spec ?? initial(choice));
    move('source');
  };
  const change = (patch: Partial<CollectionSpec>) => {
    if (patch.source) setPicker(undefined);
    setSpec((old) => {
      const next = { ...old, ...patch };
      // A new selection always replaces the entire set of sender IDs.
      if (patch.scope !== undefined && !patch.additional) delete next.additional;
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
    if (!view || active.current) return;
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
            onClick={() => send({ type: 'list' })}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
        {step === 'library' ? (
          <p className="lc-lede">
            Choose whose messages to follow and where to save their updates.
          </p>
        ) : (
          <>
            <h1 tabIndex={-1} ref={heading}>
              {current}
            </h1>
            <ol className="lc-steps">
              {Object.entries(steps).map(([key, label], i) => (
                <li key={key} aria-current={step === key ? 'step' : undefined}>
                  <span>{i + 1}</span>
                  {label}
                </li>
              ))}
            </ol>
          </>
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
            {busy === 'installBridge'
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
              <Library begin={begin} />
              <AccountTools {...controls} />
            </>
          ) : (
            <form onSubmit={submit}>
              <fieldset disabled={!!busy} className="lc-form">
                <legend>
                  {step === 'source'
                    ? 'Choose a source and senders'
                    : step === 'settings'
                      ? 'How should updates run?'
                      : 'Review note changes'}
                </legend>
                {step === 'source' && (
                  <Source
                    {...controls}
                    {...draft}
                    picker={picker}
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
                        messages.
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
                      paths={view.jobs.flatMap((job) => job.paths)}
                      preview={view.preview}
                      editing={!!target}
                    />
                  ) : (
                    <p role="alert">
                      This preview has expired. Go back and preview the changes again.
                    </p>
                  ))}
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
              </fieldset>
            </form>
          ))}
      </div>
    </div>
  );
}
