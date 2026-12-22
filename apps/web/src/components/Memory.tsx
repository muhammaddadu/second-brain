import { useState } from 'react';
import { GUIDES } from '../lib/downloads';
import { Icon } from './Nav';

const original = 'Save the route and its map tiles in the same folder.';
const addition = 'Check that every tile opens in flight mode before marking the route ready.';

export function Memory() {
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  return (
    <section id="memory" className="wrap spread" aria-labelledby="memory-heading">
      <div>
        <h2 id="memory-heading">
          You decide what your agent <em>remembers.</em>
        </h2>
        <p>
          Your map worked at home and went blank on the ridge. When you fix the problem, your coding
          agent can suggest a check for the next release.
        </p>
        <p>
          Add a project in <strong>Agent memory</strong>. Second Brain skips repeats and flags
          similar lessons. You can compare the proposed change with the original and edit it before
          you decide.
        </p>
        <p>Only approved lessons can return in future chats for that project.</p>
        <a className="text-link" href={`${GUIDES}/agent-integration.md#project-memory`}>
          Set up project memory <Icon name="external" />
        </a>
      </div>
      <div className="sample review">
        <span className="label">Try a review · Trail guide</span>
        <h3>Saving offline maps</h3>
        <div className="revision">
          <strong>Current lesson</strong>
          <p>{original}</p>
        </div>
        <div className="revision">
          <strong>Suggested addition</strong>
          <p>{addition}</p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="button"
            aria-pressed={decision === 'approve'}
            onClick={() => setDecision('approve')}
          >
            Approve
          </button>
          <button
            type="button"
            className="button"
            aria-pressed={decision === 'reject'}
            onClick={() => setDecision('reject')}
          >
            Reject
          </button>
        </div>
        <div className="outcome" role="status">
          {decision ? (
            <>
              <strong>{decision === 'approve' ? 'Updated' : 'Unchanged'} · Next chat</strong>
              <p>
                {original} {decision === 'approve' && addition}
              </p>
            </>
          ) : (
            <p>
              Choose an option to see what your agent can recall next time. This example stays in
              your browser.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
