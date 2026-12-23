import { useRef, useState } from 'react';
import { asset } from '../lib/assets';
import { Icon } from './Nav';

const views = [
  {
    id: 'library',
    label: 'Library',
    alt: 'Living Collections offers setup with Codex, a sample and a choice of People and Projects notes.',
    description:
      'Set up notes or WhatsApp replies in a chat with Codex or Claude Code. For notes, you can also use the library without AI.',
  },
  {
    id: 'question',
    label: 'Setup',
    alt: 'Codex asks what to call the walking guide project after a request for WhatsApp updates every 15 minutes.',
    description:
      'Describe the project in your own words. Answer follow-up questions, ask for changes and choose the contacts yourself.',
  },
  {
    id: 'audiences',
    label: 'People',
    alt: 'The WhatsApp setup offers individual contacts, current direct chats, new chats only, or everyone.',
    description:
      'Choose people by name or number. Decide whether to include future chats and check which numbers to leave out.',
  },
  {
    id: 'preview',
    label: 'Preview',
    alt: 'A desktop preview shows the additions to Rowan Mills’s note and the link to the Trail guide project.',
    description:
      'Check what Second Brain will add before you install a collection. If you set a schedule, later updates happen automatically.',
  },
  {
    id: 'installed',
    label: 'Schedule',
    alt: 'A running collection links Rowan Mills and Cass Ellis to the Trail guide. The next check is in 15 minutes.',
    description:
      'See what the last check added. Open a note, run another check or pause the schedule.',
  },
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
      'Follow the links from a project to your other notes. Shared tags and similar passages can reveal connections you missed.',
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
  const collectionShot = ['library', 'question', 'audiences', 'preview', 'installed'].includes(
    view.id,
  );
  const dimensions = collectionShot ? { width: 1160, height: 760 } : { width: 2240, height: 1400 };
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
          <img src={src} className="screen" alt={view.alt} {...dimensions} />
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
          <img src={src} alt={view.alt} {...dimensions} />
        </section>
      </dialog>
    </section>
  );
}
