import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_GUIDE_VERSION, renderAgentGuide, syncAgentGuide } from './agent-guide.js';
import { AGENT_GUIDE_FILE } from './paths.js';
import { createFixtureVault, type FixtureVault } from './test-support/fixture-vault.js';
import { openVault } from './vault.js';

describe('syncAgentGuide', () => {
  let fixture: FixtureVault;

  beforeEach(async () => {
    fixture = await createFixtureVault();
  });
  afterEach(async () => {
    await fixture.cleanup();
  });

  const guidePath = () => join(fixture.root, AGENT_GUIDE_FILE);

  it('writes the guide when absent, with a version+hash marker', async () => {
    await syncAgentGuide(openVault(fixture.root));
    const text = await readFile(guidePath(), 'utf8');
    expect(text).toMatch(new RegExp(`second-brain:agent-guide v${AGENT_GUIDE_VERSION} managed:`));
    expect(text).toContain('.note.json');
    expect(text).toContain('RULES.md');
  });

  it('refreshes an older, unmodified copy to the current version', async () => {
    // Simulate a v0 copy written by an earlier app version, still carrying our marker.
    const current = renderAgentGuide();
    const old = current.replace(/agent-guide v\d+/, 'agent-guide v0');
    await writeFile(guidePath(), old, 'utf8');
    await syncAgentGuide(openVault(fixture.root));
    expect(await readFile(guidePath(), 'utf8')).toBe(current); // upgraded in place
  });

  it('never clobbers an owner-edited guide (hash no longer matches its marker)', async () => {
    const edited = `${renderAgentGuide()}\n\nOwner's own extra notes here.`;
    await writeFile(guidePath(), edited, 'utf8');
    await syncAgentGuide(openVault(fixture.root));
    expect(await readFile(guidePath(), 'utf8')).toBe(edited); // left untouched
  });

  it('leaves an unrelated AGENTS.md (no marker) alone', async () => {
    const theirs = '# My own agents file\n\nNothing to do with the app.\n';
    await writeFile(guidePath(), theirs, 'utf8');
    await syncAgentGuide(openVault(fixture.root));
    expect(await readFile(guidePath(), 'utf8')).toBe(theirs);
  });

  it('describes the format the vault actually uses (ADR 0013)', async () => {
    await syncAgentGuide(openVault(fixture.root, { defaultFormat: 'markdown' }));
    const text = await readFile(guidePath(), 'utf8');
    expect(text).toContain('Markdown-powered vault');
    expect(text).toContain('YAML frontmatter');
    expect(text).toContain('`<Title>.md`');
    // The JSON envelope instructions are gone — an agent here should write Markdown.
    expect(text).not.toContain('write a new `<Title>.note.json`');
  });

  it('refreshes an unmodified guide when the vault changes format', async () => {
    const jsonVault = openVault(fixture.root);
    await syncAgentGuide(jsonVault);
    expect(await readFile(guidePath(), 'utf8')).toContain('Each note is a JSON envelope');

    // Same version, different format — the guide must still be brought in line.
    await syncAgentGuide(openVault(fixture.root, { defaultFormat: 'markdown' }));
    expect(await readFile(guidePath(), 'utf8')).toBe(renderAgentGuide('markdown'));
  });
});
