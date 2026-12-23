import { useState } from 'react';
import { GUIDES } from '../lib/downloads';
import { Icon } from './Nav';

const messages = [
  { time: '09:04', sender: 'Rowan', text: 'Can you check the ridge map in flight mode?' },
  { time: '09:12', sender: 'Rowan', text: 'The footbridge is open. We can remove the detour.' },
  { time: '09:24', sender: 'Cass', text: 'I booked the trail inspection for Friday.' },
  { time: '09:38', sender: 'Cass', text: 'I’ve updated the route. The walk is now six miles.' },
] as const;
const checks = [
  { time: '09:30', action: 'Check at 10:00' },
  { time: '10:00', action: 'Check at 10:30' },
  { time: '10:30', action: 'Replay example' },
] as const;

// Illustrative excerpts from a linked collection, with two selected senders.
// Advance only on a click. No connection, timer or personal data is involved.
export function Collections() {
  const [step, setStep] = useState(0);
  const check = checks[step] ?? checks[0];
  const previous = checks[step - 1]?.time ?? '';
  const included = messages.filter((m) => m.time <= check.time);
  const added = included.filter((m) => m.time > previous).length;
  const latest = included.at(-1);
  return (
    <section id="collections" className="wrap collections" aria-labelledby="collections-heading">
      <div className="collections-intro">
        <div>
          <span className="label">Living Collections</span>
          <h2 id="collections-heading">
            Who changed <em>the route?</em>
          </h2>
        </div>
        <p>
          Rowan says the footbridge is open again. How long is the walk now? Run the next check to
          see Cass’s answer in the guide, alongside your own reminder.
        </p>
      </div>
      <div className="fieldbook">
        <div className="correspondence">
          <span className="label">Example · Every 30 minutes</span>
          <h3>Two conversations</h3>
          <ol>
            {messages.map(({ time, sender, text }) => (
              <li key={time} className="dispatch" data-new={time > previous && time <= check.time}>
                <time>{time}</time> <strong>{sender}</strong>
                {time > check.time && <span> · Next check</span>}
                <p>{text}</p>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="button"
            onClick={() => setStep((step + 1) % checks.length)}
          >
            {check.action} <Icon name="next" />
          </button>
        </div>
        <div className="sample linked-notes" role="status" aria-atomic="true">
          <div className="label">
            {check.time} ·{' '}
            {added ? (added === 1 ? '1 new message' : `${added} new messages`) : 'No new messages'}
          </div>
          <div>
            <span className="note-folder">Projects / </span>
            <h3>Trail guide</h3>
            <p>
              Contributors · <strong>Rowan</strong> and <strong>Cass</strong>
            </p>
            <p>
              {latest?.time} · {latest?.sender} · “{latest?.text}”
            </p>
            <p className="handwritten">My note · Pack a spare compass.</p>
          </div>
          <div>
            <span className="note-folder">People / </span>
            <h3>Rowan</h3>
            <p>“{messages[1].text}”</p>
            <p>Rowan wrote 20 words or fewer in each message. One ended in a question mark.</p>
          </div>
          <div>
            <span className="note-folder">People / </span>
            <h3>Cass</h3>
            <p>“{messages[2].text}”</p>
            {step > 0 && <p>“{latest?.text}”</p>}
          </div>
          <p className="check-result">
            {step === 0 && 'The guide now links to both people.'}
            {step === 1 && 'Cass’s note and the guide both show the new distance.'}
            {step === 2 && 'No changes this time. All three notes are up to date.'}
          </p>
        </div>
      </div>
      <div className="getting-started">
        <div>
          <h3>Start with the sample.</h3>
          <p>
            Open <strong>Living Collections → Try sample</strong> in the desktop app to preview
            changes without connecting an account. Installing the sample adds real notes to your
            vault.
          </p>
          <a className="text-link" href={`${GUIDES}/agent-integration.md#living-collections`}>
            Set up a collection <Icon name="external" />
          </a>
        </div>
        <dl>
          <dt>Choose the people</dt>
          <dd>
            Choose up to eight senders from WhatsApp, Outlook or a local JSON feed. The collection
            includes messages from those people even when they’re about something else. Outlook
            needs permission to read your mailbox. The unofficial WhatsApp bridge can store other
            chats on this computer.
          </dd>
          <dt>Review the notes</dt>
          <dd>
            Keep excerpts on your computer or ask Codex or Claude Code for summaries. If you choose
            summaries, the provider may receive excerpts during the preview. Check the proposed
            changes before you approve future updates.
          </dd>
          <dt>Decide when to check</dt>
          <dd>
            Run a check yourself or set a schedule in Second Brain. If you prefer a local task in
            Codex or Claude, confirm it there. Keep Second Brain running with this vault open. You
            can pause updates at any time.
          </dd>
        </dl>
      </div>
    </section>
  );
}
