import { asset } from '../lib/assets';
import { RELEASES_URL, type ReleaseInfo } from '../lib/downloads';
import { Icon } from './Nav';

export function Hero({ release }: { release: ReleaseInfo | null }) {
  return (
    <section className="wrap hero" id="vision">
      <div className="intro">
        <a className="release" href={release?.htmlUrl ?? RELEASES_URL}>
          <span aria-hidden="true" className="stamp">
            ✳
          </span>
          {release?.tag && <span className="version">{release.tag}</span>} What’s new{' '}
          <Icon name="external" />
        </a>
        <h1>
          Your notes, in
          <br />
          <em>your next chat.</em>
        </h1>
        <p>
          Second Brain keeps notes and drawings on your computer. Let Codex, Claude Code or Gemini
          CLI find the details you’d otherwise have to repeat.
        </p>
        <div className="actions">
          <a href="#download" className="button">
            <Icon name="download" />
            Download
          </a>
          <a href="#product" className="text-link">
            See how it works <Icon name="next" />
          </a>
        </div>
      </div>
      <img
        className="swallow"
        src={asset('swallow.webp')}
        width={1402}
        height={1122}
        fetchPriority="high"
        alt=""
      />
    </section>
  );
}
