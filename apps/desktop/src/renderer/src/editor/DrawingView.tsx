import { noteDisplayName } from '@brain/core/paths';
import {
  Excalidraw,
  hashElementsVersion,
  loadFromBlob,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { ExcalidrawProps } from '@excalidraw/excalidraw/types';
import '@excalidraw/excalidraw/index.css';
import { useContext, useEffect, useRef, useState } from 'react';
import { EditorTheme } from '../appearance';
import { ErrorBoundary } from '../shell/ErrorBoundary';

const SAVE_DELAY = 650;

async function openScene(path: string) {
  const { raw, hash } = await window.vault.readDrawing(path);
  const scene = await loadFromBlob(new Blob([raw], { type: 'application/json' }), null, null);
  const original = JSON.parse(raw);
  const restored = new Set(scene.elements.map((element) => element.id));
  if (
    original.elements.some(
      (element: { id: string; isDeleted?: boolean }) =>
        !element.isDeleted && !restored.has(element.id),
    )
  ) {
    throw new Error('This scene contains unsupported elements.');
  }
  return { scene, hash, original };
}

export default function DrawingView({ path, root }: { path: string; root: string }) {
  const theme = useContext(EditorTheme);
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof openScene>>>();
  const [error, setError] = useState(false);
  const [status, setStatus] = useState('Saved');
  const [revision, setRevision] = useState(0);
  const [external, setExternal] = useState(false);
  const [recovered, setRecovered] = useState('');
  const version = useRef('');
  const pending = useRef<(() => string) | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const writing = useRef<Promise<void> | null>(null);
  const current = useRef(path);
  const hash = useRef('');

  function flush() {
    clearTimeout(timer.current);
    if (writing.current || !pending.current) return;
    const render = pending.current;
    pending.current = null;
    const raw = render();
    writing.current = window.vault
      .saveDrawing(current.current, raw, hash.current, root)
      .then((result) => {
        if (current.current !== result.path) {
          current.current = result.path;
          setRecovered(result.path);
        }
        hash.current = result.hash;
        setStatus('Saved');
      })
      .catch(() => {
        pending.current ??= render;
        setStatus('Couldn’t save');
      })
      .finally(() => {
        writing.current = null;
        if (pending.current && pending.current !== render) flush();
      });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision requests an explicit reload. The save queue lives in refs.
  useEffect(() => {
    let live = true;
    setLoaded(undefined);
    setExternal(false);
    setError(false);
    version.current = '';
    void openScene(path)
      .then((data) => {
        if (!live) return;
        hash.current = data.hash;
        setLoaded(data);
      })
      .catch(() => {
        if (live) setError(true);
      });
    const off = window.vault.onVaultChange(async (event) => {
      if (event.path !== current.current) return;
      await writing.current;
      if (live && event.hash !== hash.current) setExternal(true);
    });
    function closing(event: BeforeUnloadEvent) {
      flush();
      if (!writing.current) return;
      event.preventDefault();
      event.returnValue = false;
      void writing.current.then(() => {
        if (!pending.current && !writing.current) window.close();
      });
    }
    function leaving(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('.excalidraw')) flush();
    }
    window.addEventListener('pointerdown', leaving, true);
    window.addEventListener('beforeunload', closing);
    return () => {
      live = false;
      off();
      window.removeEventListener('pointerdown', leaving, true);
      window.removeEventListener('beforeunload', closing);
      flush();
    };
  }, [path, revision]);

  if (error)
    return (
      <p role="alert" className="p-6 text-sm">
        Couldn’t open this drawing. Check that it’s an Excalidraw scene. The file hasn’t changed.
      </p>
    );
  if (!loaded) return <p className="text-muted p-5 text-sm">Opening drawing…</p>;
  const change: NonNullable<ExcalidrawProps['onChange']> = (elements, state, files) => {
    if (state.isLoading) return;
    const next = [
      hashElementsVersion(elements),
      state.viewBackgroundColor,
      state.gridSize,
      state.gridModeEnabled,
      Object.keys(files).length,
    ].join('/');
    const previous = version.current;
    version.current = next;
    if (!previous || next === previous) return;
    setStatus('Saving…');
    pending.current = () => {
      const scene = JSON.parse(serializeAsJSON(elements, state, files, 'local'));
      return JSON.stringify({
        ...loaded.original,
        ...scene,
        appState: { ...loaded.original.appState, ...scene.appState },
      });
    };
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY);
  };
  return (
    <div className="flex h-full flex-col" data-testid="drawing-editor">
      <div className="border-edge flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm">
        <strong className="truncate">{noteDisplayName(recovered || path)}</strong>
        {recovered ? (
          <span role="status">The original changed. Your edits are in {recovered}.</span>
        ) : (
          external && (
            <span role="status">
              Changed on disk.{' '}
              {status === 'Saved' && (
                <button
                  type="button"
                  className="underline"
                  onClick={() => setRevision((n) => n + 1)}
                >
                  Reload
                </button>
              )}
            </span>
          )
        )}
        <span className="text-muted ml-auto text-xs" data-testid="drawing-save">
          {status}
        </span>
        {status === 'Couldn’t save' && (
          <button type="button" onClick={flush}>
            Retry
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <ErrorBoundary>
          <Excalidraw
            initialData={{ ...loaded.scene, scrollToContent: true }}
            onChange={change}
            theme={theme}
            name={noteDisplayName(path)}
            validateEmbeddable={false}
            onLinkOpen={(_, event) => event.preventDefault()}
            UIOptions={{ canvasActions: { saveToActiveFile: false, loadScene: false } }}
          />
        </ErrorBoundary>
      </div>
    </div>
  );
}
