/**
 * The `brain` CLI runner — a thin shell over `packages/core` (no vault logic lives here). Every
 * command resolves a vault (via `--vault` or `BRAIN_VAULT`) and calls core. `run` takes injected IO
 * (env + output sinks) so it is testable in-process; the binary entry (`cli.ts`) wires it to the
 * real process. `--json` gives stable, parseable output for read/search/tree/tag/rules.
 */
import {
  blocksToText,
  convertNote,
  convertVault,
  createNote,
  defaultNoteExtension,
  getTags,
  importMarkdownAsNote,
  indexPath,
  initVault,
  isDrawing,
  isVault,
  listTree,
  loadVault,
  markdownToBlocks,
  moveNote,
  NOTE_FORMAT_IDS,
  type NoteFormatId,
  noteExtensionOf,
  noteTitle,
  openSearchIndex,
  parseEdgeKinds,
  queueCollection,
  readDrawing,
  readNoteSnapshot,
  readNoteText,
  readRules,
  rebuildIndex,
  recallRelated,
  searchProvider,
  searchVault,
  setupCollection,
  syncIndex,
  type TreeNode,
  trashNote,
  updateNoteGuarded,
  type Vault,
} from '@brain/core';
import { boolFlag, listFlag, type ParsedArgs, parseArgs, stringFlag } from './args.js';

import { memoryCommand } from './memory-command.js';

export interface Io {
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = `brain — work with a Second Brain vault from the terminal

Usage: brain <command> [options]   (vault via --vault <path> or BRAIN_VAULT)

Commands:
  init [--format markdown|json]
                              Create/mark a vault (format = what new notes are; default: detected)
  tree | list                 Print the folder/note tree
  read <path>                 Show a note (title + text)
  search <query> [--limit N]  Search with the desktop model or BRAIN_EMBED
  collections setup [--source sample|whatsapp|outlook|file] [--kind linked|people|projects]
                              Prepare owner setup in the desktop app
  collections run --id UUID   Queue one due external collection via the desktop-installed CLI
  memory propose --project <absolute-directory> --title TEXT --lesson TEXT --source TEXT --evidence TEXT
                 [--enhance REF | --supersede REF | --distinct REF]
  memory recall --project <absolute-directory> --query TEXT
  recall <path> [--hops N] [--kinds link,tag,semantic,both] [--limit N]
                              Related notes via the knowledge graph (multi-hop)
  create <path> [--title T] [--tags a,b] [--content "markdown"]
  update <path> --base-hash HASH (from read --json) [--title T] [--tags a,b] [--content "markdown"]
  move <from> <to>            Move a note
  tag <path> [--set a,b --base-hash HASH | --add x | --remove y]
  trash <path>                Delete a note to trash (recoverable)
  convert <path> --to markdown|json
  convert --all --to markdown|json
                              Rewrite notes in the other format (original to trash)
  rules                       Show the vault's RULES.md
  index rebuild               Rebuild the derived search index

Add --json to read/search/tree/tag/rules/recall for machine-readable output.`;

function printTree(nodes: TreeNode[], io: Io, depth = 0): void {
  for (const node of nodes) {
    io.out(`${'  '.repeat(depth)}${node.type === 'folder' ? '📁' : '📄'} ${node.name}`);
    if (node.children) printTree(node.children, io, depth + 1);
  }
}

async function cmdTree(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const tree = await listTree(vault.root);
  if (boolFlag(args, 'json')) io.out(JSON.stringify(tree, null, 2));
  else printTree(tree, io);
  return 0;
}

async function cmdRead(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const path = args.positionals[1];
  if (!path) return fail(io, 'read: a note path is required');
  if (isDrawing(path)) {
    io.out(
      boolFlag(args, 'json')
        ? (await readDrawing(vault, path)).raw
        : (await readNoteText(vault, path)).text,
    );
    return 0;
  }
  const { note, hash } = await readNoteSnapshot(vault, path);
  if (boolFlag(args, 'json')) {
    io.out(JSON.stringify({ ...note, baseHash: hash }, null, 2));
  } else {
    io.out(`# ${noteTitle(path, note.meta.title)}\n\n${blocksToText(note.blocks)}`);
  }
  return 0;
}

async function cmdSearch(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const query = args.positionals.slice(1).join(' ');
  if (!query) return fail(io, 'search: a query is required');
  const limit = Number(stringFlag(args, 'limit') ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    return fail(io, 'Choose a limit between 1 and 100.');
  const hits = await searchVault(vault, query, io.env, limit);
  if (boolFlag(args, 'json')) io.out(JSON.stringify(hits, null, 2));
  else if (!hits.length) io.out('No matches.');
  else for (const h of hits) io.out(`${h.title}  (${h.path})\n  ${h.snippet}`);
  return 0;
}

async function cmdRecall(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const path = args.positionals[1];
  if (!path) return fail(io, 'recall: a seed note path is required');
  const hopsRaw = stringFlag(args, 'hops');
  const hops = hopsRaw !== undefined ? Number(hopsRaw) : undefined;
  if (hopsRaw !== undefined && (!Number.isFinite(hops) || (hops ?? 0) < 1)) {
    return fail(io, 'recall: --hops must be a positive integer');
  }
  const kindsRaw = stringFlag(args, 'kinds');
  const kinds = kindsRaw !== undefined ? parseEdgeKinds(kindsRaw) : undefined;
  const limitRaw = stringFlag(args, 'limit');
  const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
  if (limitRaw !== undefined && (!Number.isFinite(limit) || (limit ?? 0) < 1)) {
    return fail(io, 'recall: --limit must be a positive integer');
  }

  const index = openSearchIndex(indexPath(vault));
  try {
    await syncIndex(vault, index);
    const provider = await searchProvider(vault, io.env);
    const result = await recallRelated(vault, index, path, {
      ...(hops !== undefined ? { hops } : {}),
      ...(kinds !== undefined ? { kinds } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(provider ? { model: provider.model } : {}),
    });
    if (boolFlag(args, 'json')) {
      io.out(JSON.stringify(result, null, 2));
    } else if (result.hits.length === 0) {
      io.out(`No related notes within ${result.hops} hop(s) of ${result.seed.path}.`);
    } else {
      io.out(`Related to ${result.seed.title} (${result.seed.path}), hops≤${result.hops}:`);
      for (const h of result.hits) {
        const via = h.via.map((e) => e.kind).join(' → ');
        io.out(`  [${h.distance}] ${h.title}  (${h.path})${via ? `  via ${via}` : ''}`);
      }
    }
    return 0;
  } finally {
    index.close();
  }
}

/** A `--format`/`--to` value, validated against the known formats. */
function formatFlag(args: ParsedArgs, name: string): NoteFormatId | null | undefined {
  const raw = stringFlag(args, name);
  if (raw === undefined) return undefined;
  return NOTE_FORMAT_IDS.includes(raw as NoteFormatId) ? (raw as NoteFormatId) : null;
}

/**
 * `brain init [--format …]` — the only command that runs on a folder that isn't a vault yet, so it
 * is dispatched before the is-a-vault check in {@link run}.
 */
async function cmdInit(vaultPath: string, args: ParsedArgs, io: Io): Promise<number> {
  const format = formatFlag(args, 'format');
  if (format === null) {
    return fail(io, `init: --format must be one of ${NOTE_FORMAT_IDS.join(', ')}`);
  }
  const marker = await initVault(vaultPath, format ? { defaultFormat: format } : {});
  io.out(`Vault ready at ${vaultPath} (new notes: ${marker.defaultNoteFormat})`);
  return 0;
}

/** `brain convert <path> --to …` / `brain convert --all --to …`. */
async function cmdConvert(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const to = formatFlag(args, 'to');
  if (to === undefined || to === null) {
    return fail(io, `convert: --to must be one of ${NOTE_FORMAT_IDS.join(', ')}`);
  }
  if (boolFlag(args, 'all')) {
    const result = await convertVault(vault, to);
    for (const failure of result.failed) io.err(`Failed ${failure.path}: ${failure.reason}`);
    io.out(
      `Converted ${result.converted.length} note(s) to ${to}` +
        `${result.skipped.length ? `, ${result.skipped.length} already ${to}` : ''}` +
        `. New notes in this vault are now ${to}.`,
    );
    return result.failed.length > 0 ? 1 : 0;
  }
  const path = args.positionals[1];
  if (!path) return fail(io, 'convert: a note path is required (or --all)');
  const result = await convertNote(vault, path, to);
  io.out(result.converted ? `Converted ${result.from} → ${result.to}` : `Already ${to}: ${path}`);
  return 0;
}

async function cmdCreate(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const given = args.positionals[1];
  if (!given) return fail(io, 'create: a note path is required (e.g. Folder/Title)');
  // A bare path gets the vault's own extension, so an agent never has to know the format.
  const path = noteExtensionOf(given) ? given : `${given}${defaultNoteExtension(vault)}`;
  const title = stringFlag(args, 'title');
  const tags = listFlag(args, 'tags');
  const content = stringFlag(args, 'content');
  if (content !== undefined) {
    await importMarkdownAsNote(vault, path, content, {
      ...(title ? { title } : {}),
      ...(tags ? { tags } : {}),
    });
  } else {
    await createNote(vault, path, { ...(title ? { title } : {}), ...(tags ? { tags } : {}) });
  }
  io.out(`Created ${path}`);
  return 0;
}

async function cmdUpdate(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const path = args.positionals[1];
  if (!path) return fail(io, 'update: a note path is required');
  const title = stringFlag(args, 'title');
  const tags = listFlag(args, 'tags');
  const content = stringFlag(args, 'content');
  if (title === undefined && tags === undefined && content === undefined) {
    return fail(io, 'update: nothing to change (pass --title, --tags, and/or --content)');
  }
  const hash = stringFlag(args, 'base-hash');
  if (!hash)
    return fail(
      io,
      'update requires --base-hash from brain read <path> --json. Read and merge before updating.',
    );
  const result = await updateNoteGuarded(
    vault,
    path,
    {
      ...(title !== undefined ? { title } : {}),
      ...(tags ? { tags } : {}),
      ...(content !== undefined ? { blocks: await markdownToBlocks(content) } : {}),
    },
    hash,
  );
  io.out(`Updated ${result.path}`);
  return 0;
}

async function cmdMove(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const from = args.positionals[1];
  const to = args.positionals[2];
  if (!from || !to) return fail(io, 'move: usage is `brain move <from> <to>`');
  await moveNote(vault, from, to);
  io.out(`Moved ${from} → ${to}`);
  return 0;
}

async function cmdTag(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const path = args.positionals[1];
  if (!path) return fail(io, 'tag: a note path is required');
  const set = listFlag(args, 'set');
  const add = listFlag(args, 'add');
  const remove = listFlag(args, 'remove');
  const { note, hash } = await readNoteSnapshot(vault, path);
  const expected = stringFlag(args, 'base-hash');
  if (set && !expected)
    return fail(io, 'tag --set requires --base-hash from brain read <path> --json.');
  let next: string[];
  if (set) {
    next = set;
  } else {
    const current = getTags(note);
    const removeSet = new Set(remove ?? []);
    next = [...new Set([...current, ...(add ?? [])])].filter((t) => !removeSet.has(t));
  }
  const { note: saved } = await updateNoteGuarded(vault, path, { tags: next }, expected ?? hash);
  const tags = getTags(saved);
  if (boolFlag(args, 'json')) io.out(JSON.stringify({ path, tags }, null, 2));
  else io.out(`Tags: ${tags.join(', ') || '(none)'}`);
  return 0;
}

async function cmdTrash(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const path = args.positionals[1];
  if (!path) return fail(io, 'trash: a note path is required');
  await trashNote(vault, path);
  io.out(`Moved ${path} to trash`);
  return 0;
}

async function cmdRules(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  const rules = await readRules(vault);
  if (boolFlag(args, 'json')) io.out(JSON.stringify({ rules }, null, 2));
  else io.out(rules || '(no RULES.md)');
  return 0;
}

async function cmdIndex(vault: Vault, args: ParsedArgs, io: Io): Promise<number> {
  if (args.positionals[1] !== 'rebuild') return fail(io, 'index: the only subcommand is `rebuild`');
  const index = openSearchIndex(indexPath(vault));
  try {
    await rebuildIndex(vault, index);
    io.out('Index rebuilt.');
    return 0;
  } finally {
    index.close();
  }
}

function fail(io: Io, message: string): number {
  io.err(message);
  return 1;
}

/** Run the CLI. Returns the process exit code. */
export async function run(argv: string[], io: Io): Promise<number> {
  const args = parseArgs(argv);
  const command = args.positionals[0];
  if (!command || boolFlag(args, 'help')) {
    io.out(USAGE);
    return command ? 0 : 1;
  }

  if (command === 'collections') {
    try {
      if (args.positionals[1] === 'setup')
        io.out(
          JSON.stringify(setupCollection(stringFlag(args, 'source'), stringFlag(args, 'kind'))),
        );
      else if (args.positionals[1] === 'run')
        io.out(await queueCollection(io.env.BRAIN_DESKTOP_PROFILE, stringFlag(args, 'id') ?? ''));
      else return fail(io, 'Use collections setup or collections run --id UUID.');
      return 0;
    } catch {
      return fail(io, 'Check the collection parameters and use the CLI installed by Second Brain.');
    }
  }
  const vaultPath = stringFlag(args, 'vault') ?? io.env.BRAIN_VAULT;
  if (!vaultPath) return fail(io, 'No vault. Pass --vault <path> or set BRAIN_VAULT.');
  // `init` is what makes a folder a vault, so it runs before the check every other command needs.
  if (command === 'init') {
    try {
      return await cmdInit(vaultPath, args, io);
    } catch (error) {
      return fail(io, error instanceof Error ? error.message : String(error));
    }
  }
  if (!(await isVault(vaultPath))) {
    return fail(io, `Not a Second Brain vault: ${vaultPath} (run \`brain init\` to create one)`);
  }
  // loadVault (not openVault) so new notes get the format this vault recorded (ADR 0013).
  const vault = await loadVault(vaultPath);

  try {
    switch (command) {
      case 'tree':
      case 'list':
        return await cmdTree(vault, args, io);
      case 'read':
        return await cmdRead(vault, args, io);
      case 'search':
        return await cmdSearch(vault, args, io);
      case 'memory':
        io.out(await memoryCommand(vault, args));
        return 0;
      case 'recall':
        return await cmdRecall(vault, args, io);
      case 'create':
        return await cmdCreate(vault, args, io);
      case 'update':
        return await cmdUpdate(vault, args, io);
      case 'move':
        return await cmdMove(vault, args, io);
      case 'tag':
        return await cmdTag(vault, args, io);
      case 'trash':
      case 'delete':
        return await cmdTrash(vault, args, io);
      case 'convert':
        return await cmdConvert(vault, args, io);
      case 'rules':
        return await cmdRules(vault, args, io);
      case 'index':
        return await cmdIndex(vault, args, io);
      default:
        io.err(`Unknown command: ${command}`);
        io.out(USAGE);
        return 1;
    }
  } catch (error) {
    return fail(io, error instanceof Error ? error.message : String(error));
  }
}
