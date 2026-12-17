import { RELEASES_URL, type ReleaseInfo } from '../lib/downloads';
import { Icon } from './Nav';

export function Download({ release }: { release: ReleaseInfo | null }) {
  const url = release?.htmlUrl ?? RELEASES_URL;
  return (
    <section className="wrap spread" id="download">
      <div>
        <h2>
          Download
          <br />
          Second Brain
        </h2>
        <p>
          Choose a desktop installer, then open a folder or start a new one. You don’t need an
          account.
        </p>
        <a className="text-link" href={url}>
          {release?.tag} Release notes <Icon name="external" />
        </a>
      </div>
      <div className="installers">
        {release?.downloads.length ? (
          release.downloads.map((item) => (
            <a href={item.url} key={item.id}>
              <strong>{item.label}</strong>
              <span>{item.detail}</span>
              <Icon name="download" />
            </a>
          ))
        ) : (
          <a href={url}>
            <strong>Get the installers on GitHub</strong>
            <Icon name="external" />
          </a>
        )}
        <p>
          On a Mac, choose Apple menu → About This Mac to check your chip.{' '}
          <a href={url}>All builds and Debian packages</a>
        </p>
      </div>
    </section>
  );
}
