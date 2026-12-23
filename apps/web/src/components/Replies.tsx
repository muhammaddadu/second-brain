import { useState } from 'react';
import { GUIDES } from '../lib/downloads';
import { Icon } from './Nav';

// Fixed examples of separate approvals for two people. Nothing here contacts a
// model, reads a chat or reproduces the desktop's delivery logic.
const contacts = [
  { name: 'Rowan', replies: ['You’re welcome!', 'My pleasure!'] },
  { name: 'Cass', replies: ['No worries!', 'Happy to help!'] },
] as const;
const examples = [
  { message: 'Thanks!', choice: 0 },
  { message: 'Thanks so much!', choice: 1 },
  { message: 'Thanks! Can you send the map?', choice: null },
] as const;

export function Replies() {
  const [contact, setContact] = useState<(typeof contacts)[number]>(contacts[0]);
  const [example, setExample] = useState<(typeof examples)[number]>(examples[0]);
  const reply = example.choice === null ? null : contact.replies[example.choice];
  return (
    <section id="replies" className="wrap spread" aria-labelledby="replies-heading">
      <div>
        <span className="label">Automatic WhatsApp replies</span>
        <h2 id="replies-heading">
          How would <em>you reply?</em>
        </h2>
        <p>
          Tell Codex or Claude Code, “Keep it friendly. Reply to a simple thank you. Leave questions
          for me.” You can share a line from the person’s note to help with tone.
        </p>
        <p>
          Check your WhatsApp account and the person’s number. Approve a few replies for that
          person. Once enabled, Second Brain can pick one and send it without asking again. You can
          pause replies at any time.
        </p>
        <p>
          Your AI provider may receive the setup chat, any excerpt you choose and short incoming
          messages. Keep Second Brain running with this vault open.
        </p>
        <a className="text-link" href={`${GUIDES}/agent-integration.md#living-collections`}>
          Read the setup guide <Icon name="external" />
        </a>
      </div>
      <div className="sample reply-example">
        <span className="label">Example · Nothing gets sent</span>
        <fieldset>
          <legend>Who’s writing?</legend>
          <div className="levels">
            {contacts.map((option) => (
              <label key={option.name}>
                <input
                  type="radio"
                  name="sender"
                  checked={contact === option}
                  onChange={() => setContact(option)}
                />
                {option.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Pick a message</legend>
          {examples.map((option) => (
            <label className="reply-message" key={option.message}>
              <input
                type="radio"
                name="message"
                checked={example === option}
                onChange={() => setExample(option)}
              />
              {option.message}
            </label>
          ))}
        </fieldset>
        <div className="reply-result" role="status" aria-atomic="true">
          <strong>{reply ? `One possible reply to ${contact.name}` : 'No automatic reply'}</strong>
          <p>{reply ? `“${reply}”` : 'It’s a question.'}</p>
          <p>
            Approved for {contact.name} · “{contact.replies[0]}” or “{contact.replies[1]}”
          </p>
        </div>
      </div>
    </section>
  );
}
