import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { atomicWriteFile } from './atomic.js';
import { InvalidPathError, NoteConflictError } from './errors.js';
import type { NoteText } from './note-format.js';
import { DRAWING_EXTENSION, isDrawing } from './paths.js';
import { pathExists, resolveInVault, type Vault } from './vault.js';

export function drawingPath(vault: Vault, path: string) {
  if (!isDrawing(path)) throw new InvalidPathError('Expected an Excalidraw file.');
  return resolveInVault(vault, path);
}

function digest(raw: string) {
  return createHash('sha256').update(raw).digest('hex');
}

function parseScene(raw: string) {
  const scene: unknown = JSON.parse(raw);
  if (
    !scene ||
    typeof scene !== 'object' ||
    !('type' in scene) ||
    scene.type !== 'excalidraw' ||
    !('elements' in scene) ||
    !Array.isArray(scene.elements) ||
    scene.elements.some((el) => !el || typeof el.type !== 'string' || typeof el.id !== 'string') ||
    ('version' in scene && scene.version !== 1 && scene.version !== 2)
  )
    throw new Error('Unsupported Excalidraw file.');
  return scene.elements;
}

/** Index visible labels only. Never include embedded image data or deleted elements. */
export function drawingText(raw: string): NoteText {
  return {
    meta: { tags: [] },
    text: parseScene(raw)
      .filter((el) => !el.isDeleted && el.type === 'text' && typeof el.text === 'string')
      .map((el) => el.text)
      .join('\n'),
  };
}

export async function createDrawing(vault: Vault, folder: string, source?: string) {
  const raw =
    source ??
    JSON.stringify({
      type: 'excalidraw',
      version: 2,
      source: 'Second Brain',
      elements: [],
      appState: {},
      files: {},
    });
  parseScene(raw);
  const base = source ? 'Recovered drawing' : 'Drawing';
  for (let n = 0; ; n++) {
    const path = (folder ? `${folder}/` : '') + base + (n ? ` ${n}` : '') + DRAWING_EXTENSION;
    const abs = drawingPath(vault, path);
    if (await pathExists(abs)) continue;
    try {
      await atomicWriteFile(abs, raw, 'create');
      return path;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
}
export async function readDrawing(vault: Vault, path: string) {
  const raw = await readFile(drawingPath(vault, path), 'utf8');
  parseScene(raw);
  return { raw, hash: digest(raw) };
}

export async function saveDrawing(vault: Vault, path: string, raw: string, baseHash: string) {
  parseScene(raw);
  const abs = drawingPath(vault, path);
  if (digest(raw) === baseHash) return baseHash;
  await atomicWriteFile(abs, raw, async () => {
    const before = await readFile(abs, 'utf8').catch(() => null);
    if (before === null || digest(before) !== baseHash)
      throw new NoteConflictError('Drawing changed on disk.');
  });
  return digest(raw);
}
