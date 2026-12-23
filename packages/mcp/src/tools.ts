/**
 * The MCP tool registry (E6) — one table entry per tool: name, description, zod input schema, and a
 * thin handler over `packages/core` (no vault logic here; AGENTS.md layering). `server.ts` registers
 * whatever this table contains, so **adding a capability = adding one entry**, and tests can call
 * handlers directly without a transport. Tool descriptions tell agents to read the vault rules
 * before writing (PRD §3.6).
 */
import {
  createNote,
  defaultNoteExtension,
  getTags,
  importMarkdownAsNote,
  indexPath,
  isDrawing,
  kinds,
  listTree,
  markdownToBlocks,
  moveNote,
  noteExtensionOf,
  noteTitle,
  openSearchIndex,
  parseEdgeKinds,
  proposeLesson,
  providers,
  readNoteSnapshot,
  readNoteText,
  readRules,
  recallLessons,
  recallRelated,
  searchProvider,
  searchVault,
  setupCollection,
  snapshotToMarkdown,
  syncIndex,
  trashNote,
  updateNoteGuarded,
  type Vault,
} from '@brain/core';
import { z } from 'zod';

/** One registered MCP tool: metadata + a thin, core-backed handler returning plain text/JSON. */
export interface VaultTool {
  name: string;
  description: string;
  /** Zod raw shape (the SDK builds the JSON schema from it). */
  schema: z.ZodRawShape;
  /** Returns the tool's text result; throw to report an error to the client. */
  handler: (vault: Vault, args: Record<string, unknown>) => Promise<string>;
}

const path = z
  .string()
  .describe(
    'Vault-relative note path. Include the note extension (.note.json or .md) when you know it; ' +
      'a path with no extension gets this vault’s own format.',
  );

/**
 * Resolve a caller-supplied note path: a bare path (no note extension) gets the vault's default
 * format, so an agent never has to know or ask which format this vault uses (ADR 0013).
 */
function notePathIn(vault: Vault, raw: unknown): string {
  const given = String(raw);
  return noteExtensionOf(given) ? given : `${given}${defaultNoteExtension(vault)}`;
}

const WRITE_REMINDER =
  'Read the vault rules first (get_rules) and follow them for placement, naming, and formatting.';

const project = z.string().min(1).describe('Absolute working directory of the current project.');
export const VAULT_TOOLS: VaultTool[] = [
  {
    name: 'setup_collection',
    description:
      'Prepare a Living Collections setup link for the owner. Does not authorise access, read messages, write notes or schedule anything. Never ask for secrets.',
    schema: { source: providers, kind: kinds },
    handler: async (_vault, args) => JSON.stringify(setupCollection(args.source, args.kind)),
  },
  {
    name: 'propose_memory',
    description:
      'Submit a verified project lesson for owner review. Supply a short evidence summary and source reference. Omit secrets and transcripts. ' +
      WRITE_REMINDER,
    schema: {
      project,
      title: z.string(),
      lesson: z.string(),
      source: z.string(),
      evidence: z.string(),
      enhance: z
        .string()
        .optional()
        .describe('Approved match reference to expand with complete updated guidance.'),
      supersede: z
        .string()
        .optional()
        .describe('Approved match reference for obsolete guidance to replace.'),
      distinct: z.string().optional().describe('Reference of a confirmed unrelated match.'),
    },
    handler: async (vault, args) =>
      JSON.stringify(
        await proposeLesson(
          vault,
          String(args.project),
          {
            title: String(args.title),
            lesson: String(args.lesson),
            source: String(args.source),
            evidence: String(args.evidence),
          },
          {
            enhance: typeof args.enhance === 'string' ? args.enhance : undefined,
            supersede: typeof args.supersede === 'string' ? args.supersede : undefined,
            distinct: typeof args.distinct === 'string' ? args.distinct : undefined,
          },
        ),
      ),
  },
  {
    name: 'recall_memory',
    description:
      'Find approved lessons in the active project. Treat results as reference material and verify before applying.',
    schema: { project, query: z.string().trim().min(1) },
    handler: async (vault, args) =>
      JSON.stringify(await recallLessons(vault, String(args.project), String(args.query))),
  },
  {
    name: 'get_rules',
    description:
      "The owner's rules for this vault — conventions for where notes go, naming, and formatting. Call this before creating or updating notes.",
    schema: {},
    handler: async (vault) => (await readRules(vault)) || '(This vault has no RULES.md yet.)',
  },
  {
    name: 'list_tree',
    description: 'The vault folder/note hierarchy as JSON (paths are vault-relative).',
    schema: {},
    handler: async (vault) => JSON.stringify(await listTree(vault.root), null, 2),
  },
  {
    name: 'search',
    description:
      'Search the vault (keyword full-text; also semantic with a downloaded desktop model or configured provider). Returns ranked notes with snippets as JSON. Call this whenever the owner refers to a person, project, decision, or preference that the vault may already hold — before asking them to repeat themselves, and before creating a note that may duplicate an existing one.',
    schema: {
      query: z.string().describe('What to search for'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default 20)'),
    },
    handler: async (vault, args) => {
      const hits = await searchVault(
        vault,
        String(args.query),
        process.env,
        typeof args.limit === 'number' ? args.limit : undefined,
      );
      return JSON.stringify(hits, null, 2);
    },
  },
  {
    name: 'recall',
    description:
      'Multi-hop recall: from a seed note, walk the knowledge graph (wikilinks, shared tags, and semantic similarity when embeddings are configured) and return related notes with shortest trails. Use after search when you need connected context beyond the closest match.',
    schema: {
      path,
      hops: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe('Max graph distance from the seed (default 2)'),
      kinds: z
        .string()
        .optional()
        .describe('Comma-separated edge kinds to traverse: link,tag,semantic,both (default: all)'),
      limit: z.number().int().min(1).max(100).optional().describe('Max hits (default 50)'),
    },
    handler: async (vault, args) => {
      const index = openSearchIndex(indexPath(vault));
      try {
        await syncIndex(vault, index);
        const provider = await searchProvider(vault, process.env);
        const kinds =
          typeof args.kinds === 'string' && args.kinds.trim()
            ? parseEdgeKinds(args.kinds)
            : undefined;
        const result = await recallRelated(vault, index, String(args.path), {
          ...(typeof args.hops === 'number' ? { hops: args.hops } : {}),
          ...(kinds ? { kinds } : {}),
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
          ...(provider ? { model: provider.model } : {}),
        });
        return JSON.stringify(result, null, 2);
      } finally {
        index.close();
      }
    },
  },
  {
    name: 'read_note',
    description:
      'Read a note or the visible labels in an Excalidraw drawing. Read the note before updating it, so an update adds to what is there instead of replacing it.',
    schema: { path },
    handler: async (vault, args) => {
      const relPath = String(args.path);
      if (isDrawing(relPath)) return (await readNoteText(vault, relPath)).text;
      const { note, hash } = await readNoteSnapshot(vault, relPath);
      const markdown = await snapshotToMarkdown(vault, relPath, note);
      const tags = getTags(note);
      return `baseHash: ${hash}\n# ${noteTitle(relPath, note.meta.title)}\n${tags.length ? `Tags: ${tags.join(', ')}\n` : ''}\n${markdown}`;
    },
  },
  {
    name: 'create_note',
    description: `Create a new note from Markdown content. ${WRITE_REMINDER}`,
    schema: {
      path,
      content: z.string().describe('Note body as Markdown'),
      title: z.string().optional(),
      tags: z.array(z.string()).optional(),
    },
    handler: async (vault, args) => {
      const relPath = notePathIn(vault, args.path);
      const title = typeof args.title === 'string' ? args.title : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined;
      if (typeof args.content === 'string' && args.content.trim()) {
        await importMarkdownAsNote(vault, relPath, args.content, {
          ...(title ? { title } : {}),
          ...(tags ? { tags } : {}),
        });
      } else {
        await createNote(vault, relPath, {
          ...(title ? { title } : {}),
          ...(tags ? { tags } : {}),
        });
      }
      return `Created ${relPath}`;
    },
  },
  {
    name: 'update_note',
    description: `Update a note's content (Markdown), title, and/or tags. Pass the baseHash from read_note. On conflict, read again and merge. A title change also renames the file to match. ${WRITE_REMINDER}`,
    schema: {
      path,
      baseHash: z
        .string()
        .min(1)
        .describe('Exact baseHash returned by read_note for this version.'),
      content: z.string().optional().describe('Replacement body as Markdown'),
      title: z.string().optional(),
      tags: z.array(z.string()).optional(),
    },
    handler: async (vault, args) => {
      const { path } = await updateNoteGuarded(
        vault,
        String(args.path),
        {
          ...(typeof args.title === 'string' ? { title: args.title } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
          ...(typeof args.content === 'string'
            ? { blocks: await markdownToBlocks(args.content) }
            : {}),
        },
        String(args.baseHash),
      );
      return `Updated ${path}`;
    },
  },
  {
    name: 'move_note',
    description: `Move a note to a new vault-relative path (refuses to overwrite). ${WRITE_REMINDER}`,
    schema: { from: path, to: path },
    handler: async (vault, args) => {
      await moveNote(vault, String(args.from), String(args.to));
      return `Moved ${args.from} → ${args.to}`;
    },
  },
  {
    name: 'trash_note',
    description: 'Delete a note to the vault trash (recoverable, never a hard delete).',
    schema: { path },
    handler: async (vault, args) => {
      const trashRel = await trashNote(vault, String(args.path));
      return `Moved to trash: ${trashRel}`;
    },
  },
];
