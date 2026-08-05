/**
 * Deterministic transcript reading (E13, [ADR 0014]): turn an agent client's session transcript into
 * a factual skeleton of what happened, with no model involved.
 *
 * Two jobs, both pure so they are testable without a client:
 *  - {@link sessionSkeleton} — the account of the session a capture directive is grounded in, so the
 *    agent distils against facts rather than recollection.
 *  - {@link isWorthCapturing} — the "nothing happened" gate. Blocking an agent's stop costs latency
 *    and tokens, so a session that established nothing must not pay for a capture pass
 *    ([ADR 0014] → Consequences).
 *
 * This is [ADR 0014]'s option 5 kept in its proper place: activity is not insight, so a skeleton is
 * never filed as a note — it is the *input* the agent reasons over.
 *
 * Transcripts are an undocumented, client-internal format, so every field here is optional and
 * unrecognised shapes degrade to "nothing found" rather than throwing. A hook that crashes takes the
 * owner's session with it.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

/** One user turn, in order, with its text normalised to a single line. */
export interface SessionSkeleton {
  /** The owner's own prompts — the strongest signal of what the session was *for*. */
  prompts: string[];
  /** Vault-relative or absolute paths the session read or wrote, de-duplicated, in first-seen order. */
  files: string[];
  /** Shell commands run, de-duplicated, in first-seen order. */
  commands: string[];
}

/** Cap on how much of any single extracted string is kept, so one pasted file cannot dominate. */
const MAX_FIELD_CHARS = 300;
/** Cap on entries per category — a long session must not produce an unbounded directive. */
const MAX_ENTRIES = 40;

/**
 * Lines longer than this are skipped without parsing. Real transcripts carry multi-megabyte
 * `tool_result` and image entries, and `JSON.parse` on them costs real time and memory for data this
 * module never reads (only user text and tool *inputs* are collected). Generous enough that an
 * ordinary assistant turn — even one writing a large file — is still parsed.
 */
const MAX_LINE_BYTES = 1_000_000;

/** Collapse whitespace and clip, so a skeleton line is always one readable line. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_FIELD_CHARS ? `${flat.slice(0, MAX_FIELD_CHARS)}…` : flat;
}

/** Push if non-empty and not already present, respecting {@link MAX_ENTRIES}. */
function pushUnique(into: string[], value: string | undefined): void {
  if (!value) return;
  const line = oneLine(value);
  if (!line || into.length >= MAX_ENTRIES || into.includes(line)) return;
  into.push(line);
}

/**
 * Pull the text out of a content field that may be a plain string or an array of typed parts —
 * the one shape difference that actually varies across clients.
 *
 * Only `text` parts count. Real transcripts also carry `thinking`, `tool_use`, `tool_result`, and
 * `image` parts; treating any of those as owner text would put the model's own reasoning into the
 * record of what the owner asked for.
 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') parts.push(part);
    else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join(' ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Tool-input keys that carry a file path, in the order we prefer them. */
const PATH_KEYS = ['file_path', 'filePath', 'path', 'notePath', 'relPath'];
/** Tool-input keys that carry a shell command. */
const COMMAND_KEYS = ['command', 'cmd'];

/** Read one tool call's input into the skeleton. */
function collectToolUse(input: unknown, skeleton: SessionSkeleton): void {
  if (!isRecord(input)) return;
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (typeof value === 'string') {
      pushUnique(skeleton.files, value);
      break;
    }
  }
  for (const key of COMMAND_KEYS) {
    const value = input[key];
    if (typeof value === 'string') {
      pushUnique(skeleton.commands, value);
      break;
    }
  }
}

/** Walk one parsed transcript entry, whatever nesting the client used. */
function collectEntry(entry: unknown, skeleton: SessionSkeleton): void {
  if (!isRecord(entry)) return;

  // Subagent turns are interleaved into the same transcript, flagged `isSidechain`. The "user" turn
  // of a sidechain is the *orchestrator's* prompt to a subagent, not something the owner typed, so
  // counting it would both misreport what the owner asked for and inflate the salience gate.
  if (entry.isSidechain === true) return;

  // A user turn: either `{type:'user', message:{content}}` or a flat `{role:'user', content}`.
  const message = isRecord(entry.message) ? entry.message : entry;
  const role = message.role ?? entry.type;
  if (role === 'user') {
    const text = contentText(message.content);
    // Tool results come back as `user` entries in some clients; those are not owner prompts.
    if (text && !text.startsWith('[') && !isToolResult(message.content)) {
      pushUnique(skeleton.prompts, text);
    }
  }

  // Tool calls appear inside assistant content arrays.
  const content = message.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part.type === 'tool_use' || part.type === 'tool_call') {
        collectToolUse(part.input ?? part.arguments, skeleton);
      }
    }
  }
}

/** True when a content array is a tool result rather than owner-authored text. */
function isToolResult(content: unknown): boolean {
  return (
    Array.isArray(content) && content.some((part) => isRecord(part) && part.type === 'tool_result')
  );
}

/**
 * Parse a JSONL transcript into a {@link SessionSkeleton}. Unparseable lines are skipped rather than
 * failing the whole read — a truncated final line is normal for a session still being written.
 */
export function sessionSkeleton(jsonl: string): SessionSkeleton {
  const skeleton: SessionSkeleton = { prompts: [], files: [], commands: [] };
  for (const line of jsonl.split('\n')) {
    // Length check before parse: skipping one oversized `tool_result` is far cheaper than parsing it,
    // and this module would discard it anyway.
    if (line.length > MAX_LINE_BYTES) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    collectEntry(parsed, skeleton);
  }
  return skeleton;
}

/**
 * The "nothing happened" gate. A session earns a capture pass only if the owner actually directed it
 * — a prompt plus some work done. A session with no prompts is an automated or aborted run; one with
 * prompts but no files or commands is conversation that changed nothing.
 *
 * Deliberately conservative in the *cheap* direction: the cost of a false negative is a missed note
 * the owner can still ask for, while a false positive taxes every trivial session until the owner
 * turns the whole thing off.
 */
export function isWorthCapturing(skeleton: SessionSkeleton): boolean {
  if (skeleton.prompts.length === 0) return false;
  return skeleton.files.length > 0 || skeleton.commands.length > 0;
}

/** Render a skeleton as the plain-text block embedded in a capture directive. */
export function renderSkeleton(skeleton: SessionSkeleton): string {
  const sections: string[] = [];
  const add = (label: string, items: string[]) => {
    if (items.length > 0) sections.push(`${label}:\n${items.map((i) => `- ${i}`).join('\n')}`);
  };
  add('What the owner asked', skeleton.prompts);
  add('Files touched', skeleton.files);
  add('Commands run', skeleton.commands);
  return sections.length > 0 ? sections.join('\n\n') : '(nothing recorded)';
}
