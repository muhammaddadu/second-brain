import { useState } from 'react';
import { GUIDES } from '../lib/downloads';
import { Icon } from './Nav';

// Fixed excerpts from the sample notebook. The prompt has four key terms.
const examples = [
  {
    title: 'Map storage',
    count: 4,
    text: 'Offline maps. Store each route and its map tiles in the same folder.',
  },
  { title: 'Trail guide', count: 3, text: 'Offline maps. Save the route and map tiles together.' },
  { title: 'Ridge walk', count: 2, text: 'Test the offline maps along the ridge.' },
];
const levels = [
  { label: 'Rules only', min: 0 },
  { label: '50%', min: 2 },
  { label: '75%', min: 3 },
  { label: '100%', min: 4 },
];

export function Ambient() {
  const [minimum, setMinimum] = useState(3);
  return (
    <section id="ambient" className="wrap spread">
      <div>
        <h2>
          Which notes reach <em>your agent?</em>
        </h2>
        <p>
          Last week you decided how to save maps for offline walks. Today you’re writing the code.
          Your agent can find that decision in the notes you already wrote.
        </p>
        <p>
          On Mac or Linux, connect an agent in <strong>Settings → Agent access</strong>. Share just
          your rules and folder path, or include excerpts that match your prompt. Your agent may
          send this context to its provider.
        </p>
        <a href={`${GUIDES}/agent-integration.md#connect-a-coding-agent`} className="text-link">
          Set up an agent <Icon name="external" />
        </a>
      </div>
      <div className="sample" id="value">
        <span className="label">Example prompt</span>
        <blockquote>
          “How do we <u>store</u> <u>offline</u> <u>route</u> <u>maps</u>?”
        </blockquote>
        <fieldset>
          <legend>How many of the four key words need to match?</legend>
          <div className="levels">
            {levels.map(({ label, min }) => (
              <label key={label}>
                <input
                  type="radio"
                  name="level"
                  checked={minimum === min}
                  onChange={() => setMinimum(min)}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <ul aria-live="polite">
          {examples.map((note) => {
            const included = minimum > 0 && note.count >= minimum;
            return (
              <li key={note.title} data-included={included}>
                <div>
                  <strong>{note.title}</strong>
                  <span>
                    {note.count}/4 words · {included ? 'Included' : 'Skipped'}
                  </span>
                </div>
                <p>{note.text}</p>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
