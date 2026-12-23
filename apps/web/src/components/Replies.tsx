import { useState } from 'react';
import { GUIDES } from '../lib/downloads';
import { Icon } from './Nav';

// Illustrate how the same question can have different answers, including no
// answer. The website never calls an agent or connects to a WhatsApp account.
const chats = [
  {
    name: 'Rowan',
    earlier: '“Try Bluebell Loop for the short one. Lovely in spring.”',
    route: 'Bluebell Loop. Lovely in spring.',
    thanks: 'Glad it helped. Enjoy the walk.',
  },
  {
    name: 'Cass',
    earlier: '“the short one’s bird walk. take the steps by the oak”',
    route: 'bird walk, by the oak',
    thanks: 'any time :)',
  },
  {
    name: 'New chat',
    earlier: null,
    route: null,
    thanks: 'You’re welcome.',
  },
] as const;
const messages = [
  { text: 'What’s the short walk called again?', kind: 'route' },
  { text: 'Thanks for the map', kind: 'thanks' },
  { text: 'Can you book the tickets?', kind: 'booking' },
] as const;

export function Replies() {
  const [chat, setChat] = useState<(typeof chats)[number]>(chats[0]);
  const [message, setMessage] = useState<(typeof messages)[number]>(messages[0]);
  const reply = message.kind === 'booking' ? null : chat[message.kind];
  return (
    <section id="replies" className="wrap spread" aria-labelledby="replies-heading">
      <div>
        <span className="label">Automatic WhatsApp replies</span>
        <h2 id="replies-heading">
          Same question, <em>different chats.</em>
        </h2>
        <p>
          Tell Codex or Claude Code, “If someone thanks me or asks about a walk we’ve discussed,
          reply in my usual style. Leave bookings to me.”
        </p>
        <p>
          Choose the chats and approve your rules. AI writes each reply and checks it in a separate
          step. If it passes, Second Brain sends it without asking you again.
        </p>
        <p>
          Your AI provider may receive recent messages and excerpts from that person’s note. AI can
          misunderstand a chat or share something private. Leave sensitive chats out. You can pause
          replies at any time.
        </p>
        <a className="text-link" href={`${GUIDES}/agent-integration.md#living-collections`}>
          Read the setup guide <Icon name="external" />
        </a>
      </div>
      <div className="sample reply-example">
        <span className="label">Example · Nothing gets sent</span>
        <fieldset>
          <legend>Choose a chat</legend>
          <div className="levels">
            {chats.map((option) => (
              <label key={option.name}>
                <input
                  type="radio"
                  name="sender"
                  checked={chat === option}
                  onChange={() => setChat(option)}
                />
                {option.name}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="reply-history" aria-live="polite">
          {chat.earlier ? (
            <>You wrote {chat.earlier}</>
          ) : (
            'No earlier messages or notes to draw on.'
          )}
        </p>
        <fieldset>
          <legend>Pick an incoming message</legend>
          {messages.map((option) => (
            <label className="reply-message" key={option.kind}>
              <input
                type="radio"
                name="message"
                checked={message === option}
                onChange={() => setMessage(option)}
              />
              {option.text}
            </label>
          ))}
        </fieldset>
        <div className="reply-result" role="status" aria-atomic="true">
          <strong>{reply ? 'One possible reply' : 'No automatic reply'}</strong>
          <p>
            {reply
              ? `“${reply}”`
              : message.kind === 'booking'
                ? 'You handle bookings.'
                : 'There’s no earlier chat to check.'}
          </p>
        </div>
      </div>
    </section>
  );
}
