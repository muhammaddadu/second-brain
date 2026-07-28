/**
 * The "format-blind above the envelope" claim (ADR 0013 / data-model capability matrix): search,
 * databases, and recall work on Markdown notes with no format-specific code. If any of these needed
 * a `.md` branch, the layering rule would be broken.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProperty, createDatabase, listRows, setRowProperty } from './database.js';
import { exportNoteToMarkdown } from './import-export.js';
import { recallRelated } from './recall.js';
import {
  hybridSearch,
  indexPath,
  openSearchIndex,
  rebuildIndex,
  type SearchIndex,
  syncIndex,
} from './search.js';
import {
  createMarkdownFixtureVault,
  FIXTURE_TIMESTAMP,
  type FixtureVault,
} from './test-support/fixture-vault.js';
import { createNote, readNote, updateNoteBlocks, type Vault } from './vault.js';
import { initVault, loadVault } from './vault-init.js';

const clock = () => FIXTURE_TIMESTAMP;

describe('derived features over a Markdown vault', () => {
  let fixture: FixtureVault;
  let vault: Vault;
  let index: SearchIndex;

  beforeEach(async () => {
    fixture = await createMarkdownFixtureVault();
    await initVault(fixture.root, { now: clock });
    vault = await loadVault(fixture.root, { now: clock });
    index = openSearchIndex(indexPath(vault));
  });
  afterEach(async () => {
    index.close();
    await fixture.cleanup();
  });

  it('indexes .md notes and finds them by keyword', async () => {
    await rebuildIndex(vault, index);
    const hits = await hybridSearch(index, 'Markdown adapter', null);
    expect(hits[0]?.path).toBe('Journal/2026-07-08.md');
    expect(hits[0]?.title).toBe('Tuesday');
  });

  it('indexes a note that has no frontmatter, titling it from the filename', async () => {
    await rebuildIndex(vault, index);
    const hits = await hybridSearch(index, 'no header', null);
    expect(hits[0]?.path).toBe('Notes/Plain Note.md');
    expect(hits[0]?.title).toBe('Plain Note');
  });

  it('picks up an edit incrementally, like any other note', async () => {
    await syncIndex(vault, index);
    await updateNoteBlocks(vault, 'Notes/Plain Note.md', [
      { type: 'paragraph', content: [{ type: 'text', text: 'Rewritten entirely.', styles: {} }] },
    ]);
    await syncIndex(vault, index);
    expect((await hybridSearch(index, 'Rewritten', null))[0]?.path).toBe('Notes/Plain Note.md');
    expect(await hybridSearch(index, 'no header', null)).toHaveLength(0);
  });

  it('rebuilding the index from Markdown files reproduces the same results (derived)', async () => {
    await rebuildIndex(vault, index);
    const before = (await hybridSearch(index, 'Markdown adapter', null)).map((h) => h.path);
    index.clear();
    await rebuildIndex(vault, index);
    expect((await hybridSearch(index, 'Markdown adapter', null)).map((h) => h.path)).toEqual(
      before,
    );
  });

  it('recalls related notes across a wikilink between Markdown notes', async () => {
    // The fixture's journal note links to [[Alpha]]; create that note in the vault's own format.
    await createNote(vault, 'Notes/Alpha.md', { title: 'Alpha' });
    await syncIndex(vault, index);
    const result = await recallRelated(vault, index, 'Journal/2026-07-08.md', { hops: 1 });
    expect(result.hits.map((h) => h.path)).toContain('Notes/Alpha.md');
  });

  it('runs a database of Markdown rows, with properties in frontmatter', async () => {
    await createDatabase(vault, 'Tasks');
    const property = await addProperty(vault, 'Tasks', {
      name: 'Status',
      type: 'select',
      options: ['Todo', 'Done'],
    });
    await createNote(vault, 'Tasks/Ship it.md', { title: 'Ship it' });
    await setRowProperty(vault, 'Tasks', 'Tasks/Ship it.md', property.id, 'Done');

    // Stored as YAML frontmatter, not a JSON envelope…
    const raw = await readFile(join(fixture.root, 'Tasks/Ship it.md'), 'utf8');
    expect(raw.startsWith('---\n')).toBe(true);
    expect(raw).toContain('properties:');
    expect(raw).toContain('Done');

    // …and read back as a row like any other.
    const rows = await listRows(vault, 'Tasks');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.properties[property.id]).toBe('Done');
    expect((await readNote(vault, 'Tasks/Ship it.md')).meta.properties?.[property.id]).toBe('Done');

    // Export still renders the property header above the body.
    expect(await exportNoteToMarkdown(vault, 'Tasks/Ship it.md')).toContain('Status');
  });
});
