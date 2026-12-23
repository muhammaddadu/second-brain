import { useEffect, useState } from 'react';
import { Ambient } from './components/Ambient';
import { Collections } from './components/Collections';
import { Download } from './components/Download';
import { Hero } from './components/Hero';
import { Memory } from './components/Memory';
import { Brand, Icon, Nav } from './components/Nav';
import { Product } from './components/Product';
import { asset } from './lib/assets';
import { fetchLatestRelease, GITHUB_URL, GUIDES, type ReleaseInfo } from './lib/downloads';
import { ThemeProvider } from './lib/theme';

const questions = [
  [
    'How do I connect WhatsApp or Outlook?',
    'For WhatsApp, use a running verygoodplugins WhatsApp MCP bridge or build one in the app with Git, Go 1.26 or later and a C compiler. To pair a new device, scan the QR code with your phone. For Outlook, enter a Microsoft Entra public client ID and sign in with Microsoft.',
  ],
  [
    'How does Second Brain find recent senders?',
    'Enter one sender yourself or choose Find recent senders. Second Brain checks up to 100 incoming messages from the past seven days and lists up to 30 senders. You can pick up to eight per collection. Nobody else joins automatically.',
  ],
  [
    'How much of my account can a collection see?',
    'Second Brain uses incoming text from the WhatsApp direct chats you select, or Inbox subjects and previews from the Outlook senders you choose. The unofficial WhatsApp bridge can also sync and store other chats on this computer. Microsoft’s permission covers your whole mailbox. Only link accounts on a device you trust.',
  ],
  [
    'Can I run a collection without AI?',
    'Yes. Second Brain can save excerpts and count how many messages contain a question mark. For AI summaries, sign in to the Codex or Claude Code command line tool. The provider may receive up to 800 characters per message during the preview and on later runs.',
  ],
  [
    'Can Codex or Claude run the schedule?',
    'Yes, if your client supports local recurring tasks. Install the Second Brain command line tool, copy the setup instructions into your client and confirm the schedule there. Check the run history in Second Brain to see when it worked. You can also use the built-in timer every 15 or 30 minutes, hourly or daily. Both options need Second Brain running with the right vault open.',
  ],
  [
    'Can I keep my Markdown files?',
    'Yes. Open the folder and edit your .md files in place. You can also create rich notes in JSON, organise them in tables and boards, and export your notes to Markdown. Drawings stay in Excalidraw format.',
  ],
  [
    'Does anything leave my computer?',
    'Notes and the search index live on your computer. Built-in search models work offline once downloaded. If you choose a remote model, it receives the text it processes. Connected agents can pass rules, paths and excerpts to their providers.',
  ],
  [
    'Do I need to run an AI model?',
    'No. Keyword search works straight away. To search by meaning, download a built-in model or connect Ollama or LM Studio. On supported Macs, Apple Intelligence can summarise search results when you ask.',
  ],
  [
    'What happens when I quit the app?',
    'Collection checks stop when you quit. By default, Second Brain checks your files for changes the next time you open it. To keep the last folder up to date, choose a built-in model and enable background indexing in Settings → Semantic search. The helper waits for external power and groups rapid edits together.',
  ],
  [
    'Which agents can I connect?',
    'On macOS and Linux, connect Codex, Claude Code or Gemini CLI in Settings. On Windows, use the command line. Other tools can work with the same files through the MCP server.',
  ],
  [
    'What if my agent suggests the same lesson twice?',
    'Second Brain skips repeated text and flags matching titles or similar wording. Your agent can propose an addition or a replacement. You can compare both versions before you decide. Approving the update retires the old version and keeps its history. Rejecting it leaves the current lesson in place.',
  ],
  [
    'Where does agent memory live?',
    'Lessons, sources and review history stay in a local file in your vault. The app keeps them out of ordinary note search. A connected agent may send approved lessons to its provider. Pause a project to stop new suggestions and recall, or retire a lesson you no longer need.',
  ],
  [
    'Can an agent change my notes?',
    'The desktop connection shares context without granting write access. Agents with file access, the CLI or the MCP server can write notes. The optional Claude Code capture hook can file updates automatically. Keep backups and avoid editing the same note at the same time.',
  ],
] as const;

export default function App() {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchLatestRelease(controller.signal).then((info) => {
      if (!controller.signal.aborted) setRelease(info);
    });
    return () => controller.abort();
  }, []);
  return (
    <ThemeProvider>
      <div id="top">
        <Nav />
        <main id="main">
          <Hero release={release} />
          <Product />
          <Collections />
          <Memory />
          <Ambient />
          <section id="questions" className="wrap spread">
            <div>
              <h2>Questions</h2>
              <a className="text-link" href={`${GUIDES}/getting-started.md`}>
                Read the guide <Icon name="external" />
              </a>
              <img
                className="map"
                src={asset('map.webp')}
                alt=""
                loading="lazy"
                width={720}
                height={360}
              />
            </div>
            <div className="answers">
              {questions.map(([q, a]) => (
                <details key={q}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </section>
          <Download release={release} />
        </main>
        <footer className="wrap">
          <Brand />
          <a href={GITHUB_URL}>GitHub</a>
          <a href={`${GITHUB_URL}/issues`}>Report an issue</a>
          <a href="#top">Back to top ↑</a>
        </footer>
      </div>
    </ThemeProvider>
  );
}
