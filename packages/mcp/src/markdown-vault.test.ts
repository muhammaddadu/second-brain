/**
 * E12: the MCP surface is format-agnostic. Against a **Markdown** vault, the same tools create, read,
 * and update notes with no new arguments — content crosses as Markdown either way (ADR 0013).
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initVault, loadVault, readNote } from '@brain/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createVaultServer } from './server.js';

let root: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  if (result.isError) throw new Error(first?.text ?? 'tool error');
  return first?.text ?? '';
}

async function revision(path: string) {
  return (await call('read_note', { path })).match(/^baseHash: (\w+)/)?.[1];
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'brain-mcp-md-'));
  await initVault(root, { defaultFormat: 'markdown' });
  const server = createVaultServer(await loadVault(root));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(clientTransport);
});

afterAll(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

it('creates notes in the vault’s format from a bare path', async () => {
  // The agent supplies no extension and never learns the vault's format.
  await call('create_note', {
    path: 'Journal/2026-07-28',
    title: 'Daily summary',
    tags: ['journal'],
    content: 'Summarised the day: shipped Markdown vaults.',
  });

  const raw = await readFile(join(root, 'Journal/2026-07-28.md'), 'utf8');
  expect(raw.startsWith('---\n')).toBe(true);
  expect(raw).toContain('title: Daily summary');
  expect(raw).toContain('shipped Markdown vaults');

  const note = await readNote(await loadVault(root), 'Journal/2026-07-28.md');
  expect(note.meta.tags).toEqual(['journal']);
});

it('honours an explicit .md path too', async () => {
  await call('create_note', { path: 'Notes/Explicit.md', content: 'Body.' });
  expect(await readFile(join(root, 'Notes/Explicit.md'), 'utf8')).toContain('Body.');
});

it('reads a Markdown note back as Markdown', async () => {
  const text = await call('read_note', { path: 'Journal/2026-07-28.md' });
  expect(text).toContain('# Daily summary');
  expect(text).toContain('shipped Markdown vaults');
});

it('updates a Markdown note, preserving its metadata', async () => {
  await call('update_note', {
    baseHash: await revision('Journal/2026-07-28.md'),
    path: 'Journal/2026-07-28.md',
    content: 'Rewritten body.',
  });
  const raw = await readFile(join(root, 'Journal/2026-07-28.md'), 'utf8');
  expect(raw).toContain('title: Daily summary');
  expect(raw).toContain('Rewritten body.');
  expect(raw).not.toContain('shipped Markdown vaults');
});

it('searches and lists Markdown notes', async () => {
  expect(await call('search', { query: 'Rewritten' })).toContain('Journal/2026-07-28.md');
  expect(await call('list_tree')).toContain('2026-07-28');
});
