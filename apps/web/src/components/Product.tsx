import { useRef, useState } from 'react';
import { asset } from '../lib/assets';
import { Icon } from './Nav';

const views = [
  {
    id: 'write',
    label: 'Write',
    alt: 'A project note about offline maps, with tags, a linked note and a list for the next walk.',
    description:
      'Open an existing Markdown folder or start a new notebook. Link notes with double brackets as you write.',
  },
  {
    id: 'draw',
    label: 'Draw',
    alt: 'An Excalidraw sketch of a walking route around a tarn with four stops.',
    description:
      'Sketch a route or a system diagram. Your drawings stay editable as ordinary .excalidraw files.',
  },
  {
    id: 'find',
    label: 'Search',
    alt: 'A search for “offline maps” returns three notes, each with a highlighted excerpt.',
    description:
      'Search titles, notes and text in drawings. The editor, command line and MCP server use the same index.',
  },
  {
    id: 'graph',
    label: 'Graph',
    alt: 'A graph connecting the trail guide to the map storage note, field journal and other related notes.',
    description:
      'Follow links between projects, people and ideas. Explore connections through shared tags and similar passages.',
  },
  {
    id: 'memory',
    label: 'Memory',
    alt: 'The Agent memory inbox shows a proposed flight mode check alongside the original offline map lesson and evidence from a ridge walk.',
    description:
      'Compare a proposed update with the current lesson. Read the evidence and decide what your agent should remember for this project.',
  },
] as const;

export function Product() {
  const [view, setView] = useState<(typeof views)[number]>(views[0]);
  const dialog = useRef<HTMLDialogElement>(null);
  const src = asset(`shots/${view.id}.webp`);
  return (
    <section aria-label="Product tour" className="wrap tour" id="product">
      <figure id="see">
        <button
          type="button"
          className="scene"
          aria-label={`Enlarge screenshot. ${view.alt}`}
          onClick={() => dialog.current?.showModal()}
        >
          <img src={asset('lake.webp')} className="lake" alt="" width={1942} height={809} />
          <img src={src} className="screen" alt={view.alt} width={2240} height={1400} />
          <span className="enlarge">
            <Icon name="expand" />
          </span>
        </button>
        <figcaption id="features">
          <fieldset aria-label="Choose a screenshot" className="choices">
            {views.map((option) => (
              <button
                type="button"
                key={option.id}
                aria-pressed={view.id === option.id}
                onClick={() => setView(option)}
              >
                <Icon name={option.id} />
                {option.label}
              </button>
            ))}
          </fieldset>
          <p aria-live="polite">{view.description}</p>
        </figcaption>
      </figure>
      <dialog ref={dialog} aria-label={`${view.label} screenshot`}>
        <form method="dialog">
          <button className="icon" aria-label="Close screenshot" type="submit">
            <Icon name="close" />
          </button>
        </form>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need focus here to pan the enlarged image on narrow screens. */}
        <section className="zoom" aria-label="Scrollable screenshot" tabIndex={0}>
          <img src={src} alt={view.alt} width={2240} height={1400} />
        </section>
      </dialog>
    </section>
  );
}
