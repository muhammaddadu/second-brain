/**
 * Test harness: a throwaway temp-dir vault seeded with synthetic notes. Real files on disk so
 * tests exercise the true I/O path (AGENTS.md: temp-dir fixture vaults, synthetic notes only —
 * never a personal vault). Callers must `cleanup()` when done.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type NoteEnvelope, serializeNote } from '../envelope.js';
import { BRAIN_DIR, INDEX_DB, RULES_FILE } from '../paths.js';

export interface FixtureVault {
  /** Absolute path to the temp vault root. */
  root: string;
  /** Remove the temp directory. */
  cleanup: () => Promise<void>;
}

/** A fixed timestamp so fixture notes and deterministic-clock tests are reproducible. */
export const FIXTURE_TIMESTAMP = '2026-07-09T12:00:00.000Z';

function synthNote(title: string, tags: string[], text: string): NoteEnvelope {
  return {
    version: 1,
    meta: { title, tags, created: FIXTURE_TIMESTAMP, updated: FIXTURE_TIMESTAMP },
    blocks: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text, styles: {} }],
      },
    ],
  };
}

/** The synthetic notes seeded into every fixture vault, by vault-relative path. */
export const FIXTURE_NOTES: Record<string, NoteEnvelope> = {
  'Journal/2026-07-07.note.json': synthNote('Monday', ['journal'], 'Shipped the vault core.'),
  'Projects/alpha/index.note.json': synthNote('Alpha', ['project-x', 'decisions'], 'Kickoff.'),
};

/**
 * Create a fresh temp-dir vault with {@link FIXTURE_NOTES}, a RULES.md, and a placeholder
 * `.brain/index.db` (to prove the tree ignores reserved internals).
 */
export async function createFixtureVault(): Promise<FixtureVault> {
  const root = await mkdtemp(join(tmpdir(), 'brain-vault-'));

  for (const [relPath, note] of Object.entries(FIXTURE_NOTES)) {
    const abs = join(root, relPath);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, serializeNote(note), 'utf8');
  }

  await writeFile(
    join(root, RULES_FILE),
    '# Rules\n\nSummarise the last 24 hours daily.\n',
    'utf8',
  );
  await mkdir(join(root, BRAIN_DIR), { recursive: true });
  await writeFile(join(root, BRAIN_DIR, INDEX_DB), '', 'utf8');

  return {
    root,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** The synthetic `.md` notes seeded into a Markdown fixture vault, by vault-relative path. */
export const FIXTURE_MARKDOWN_NOTES: Record<string, string> = {
  // Full envelope in frontmatter — what the app itself writes (ADR 0013).
  'Journal/2026-07-08.md': `---
version: 1
title: Tuesday
tags:
  - journal
created: ${FIXTURE_TIMESTAMP}
updated: ${FIXTURE_TIMESTAMP}
---

Wrote the Markdown adapter. See [[Alpha]].
`,
  // No frontmatter at all, and an unknown key elsewhere — an "arbitrary Markdown folder" note.
  'Notes/Plain Note.md': '# Plain Note\n\nJust Markdown, no header.\n',
  'Notes/Foreign.md': `---
title: Foreign
aliases:
  - Old Name
tags: alpha, beta
---

Written by another tool.
`,
};

/**
 * Create a fresh temp-dir vault of **Markdown** notes, as if the owner pointed the app at an
 * existing `.md` folder: no `.brain/` marker, no JSON notes (E12 / ADR 0013).
 */
export async function createMarkdownFixtureVault(): Promise<FixtureVault> {
  const root = await mkdtemp(join(tmpdir(), 'brain-md-vault-'));
  for (const [relPath, text] of Object.entries(FIXTURE_MARKDOWN_NOTES)) {
    const abs = join(root, relPath);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, text, 'utf8');
  }
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}
