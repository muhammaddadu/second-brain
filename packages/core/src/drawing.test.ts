import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createDrawing, readDrawing, saveDrawing } from './drawing.js';
import { NoteConflictError } from './errors.js';
import { createFixtureVault, type FixtureVault } from './test-support/fixture-vault.js';
import { collectNotePaths, listTree } from './tree.js';
import { openVault, renameNote, trashNote, type Vault } from './vault.js';
import { searchVault } from './vault-search.js';

let fixture: FixtureVault;
let vault: Vault;
beforeEach(async () => {
  fixture = await createFixtureVault();
  vault = openVault(fixture.root);
});
afterEach(async () => {
  await fixture.cleanup();
});
const scene = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  elements: [
    { id: 'label', type: 'text', text: 'gardenplan' },
    { id: 'old', type: 'text', text: 'removedlabel', isDeleted: true },
    { id: 'image', type: 'image', fileId: 'xyz' },
  ],
  files: { xyz: { dataURL: 'imagecontents' } },
});
it('creates distinct drawings concurrently and keeps them out of note conversion', async () => {
  const paths = await Promise.all(
    Array.from({ length: 3 }, () => createDrawing(vault, 'Projects')),
  );
  expect(new Set(paths).size).toBe(3);
  expect(collectNotePaths(await listTree(vault.root))).not.toContain(paths[0]);
  const path = await renameNote(vault, 'Projects/Drawing.excalidraw', 'Map.excalidraw');
  await expect(renameNote(vault, path, 'Map.md')).rejects.toThrow();
  await trashNote(vault, path);
  await expect(readDrawing(vault, path)).rejects.toThrow();
});
it('indexes only visible text and preserves the original scene when a concurrent edit wins', async () => {
  const path = await createDrawing(vault, '');
  const { hash } = await readDrawing(vault, path);
  await saveDrawing(vault, path, scene, hash);
  const find = (q: string) => searchVault(vault, q, { BRAIN_EMBED: 'off' });
  expect((await find('gardenplan'))[0]?.path).toBe(path);
  expect(await find('removedlabel')).toEqual([]);
  expect(await find('imagecontents')).toEqual([]);
  const loaded = await readDrawing(vault, path);
  expect(loaded.raw).toBe(scene);
  const file = join(vault.root, path);
  await writeFile(file, 'external');
  await expect(saveDrawing(vault, path, `${scene} `, loaded.hash)).rejects.toThrow(
    NoteConflictError,
  );
  expect(await readFile(file, 'utf8')).toBe('external');
  await expect(readDrawing(vault, path)).rejects.toThrow();
});
it('rejects malformed or future scenes and paths outside the vault', async () => {
  await expect(createDrawing(vault, '../escape')).rejects.toThrow();
  await expect(createDrawing(vault, '', '{}')).rejects.toThrow();
  await expect(
    createDrawing(vault, '', scene.replace('"version":2', '"version":99')),
  ).rejects.toThrow();
  await expect(readDrawing(vault, 'RULES.md')).rejects.toThrow();
});
