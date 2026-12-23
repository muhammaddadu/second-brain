import { useEffect, useRef, useState } from 'react';
import { asset } from '../lib/assets';
import { type Device, detectDevice, suggestDownload } from '../lib/device';
import type { ReleaseInfo } from '../lib/downloads';
import { InstallerLinks, MAC_HELP } from './Download';
import { Icon } from './Nav';

export function Hero({ release }: { release: ReleaseInfo | null }) {
  return (
    <section className="wrap hero" id="vision">
      <div className="intro">
        <a className="release" href="#replies">
          <span aria-hidden="true" className="stamp">
            ✳
          </span>
          {release?.tag && <span className="version">{release.tag}</span>} Preview WhatsApp replies
          <Icon name="next" />
        </a>
        <h1>
          From chats to
          <br />
          <em>linked notes.</em>
        </h1>
        <p className="intro-copy">
          Keep WhatsApp and Outlook updates in project notes on your computer. For automatic
          WhatsApp replies, choose who gets them and approve the exact words.
        </p>
        <DownloadActions release={release} />
        <p className="systems">For Mac, Windows and Linux</p>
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

function DownloadActions({ release }: { release: ReleaseInfo | null }) {
  const [device, setDevice] = useState<Device | null>(null);
  const picker = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    void detectDevice(navigator).then(setDevice);
  }, []);

  const suggestion = suggestDownload(device, release?.downloads ?? []);
  const match = suggestion?.match;
  const choices = suggestion?.choices;
  const action = (
    <>
      <Icon name="download" />
      <span>
        Download{suggestion && ` for ${suggestion.label}`}
        {match && <small>{match.detail}</small>}
      </span>
    </>
  );

  return (
    <div className="actions">
      {choices ? (
        <>
          <button
            type="button"
            className="button"
            aria-haspopup="dialog"
            onClick={() => picker.current?.showModal()}
          >
            {action}
          </button>
          <dialog ref={picker} className="picker" aria-labelledby="picker-title">
            <form method="dialog">
              <h2 id="picker-title">Which processor?</h2>
              <button className="icon" aria-label="Close" type="submit">
                <Icon name="close" />
              </button>
            </form>
            <div className="installers">
              <InstallerLinks items={choices} />
              <p>
                {device === 'choose-mac' ? (
                  MAC_HELP
                ) : (
                  <>
                    Run <code>uname -m</code> in a terminal. Choose x64 for x86_64 or ARM64 for
                    aarch64.
                  </>
                )}
              </p>
            </div>
          </dialog>
        </>
      ) : (
        <a href={match?.url ?? '#download'} className="button">
          {action}
        </a>
      )}
      {suggestion ? (
        <a href="#download" className="text-link">
          Another device <Icon name="next" />
        </a>
      ) : (
        <a href="#product" className="text-link">
          See how it works <Icon name="next" />
        </a>
      )}
    </div>
  );
}
