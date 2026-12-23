import { useEffect, useState } from 'react';
import { Ambient } from './components/Ambient';
import { Collections } from './components/Collections';
import { Download } from './components/Download';
import { Hero } from './components/Hero';
import { Memory } from './components/Memory';
import { Brand, Icon, Nav } from './components/Nav';
import { Product } from './components/Product';
import { Replies } from './components/Replies';
import { asset } from './lib/assets';
import { fetchLatestRelease, GITHUB_URL, GUIDES, type ReleaseInfo } from './lib/downloads';
import { ThemeProvider } from './lib/theme';

const questions = [
  [
    'Can I set this up in a chat?',
    'Install the Codex or Claude Code command-line app, sign in and open Living Collections. Describe the notes or replies you want. Ask for changes before you choose contacts and approve the plan. The provider receives your request, the current draft, the last question and any line you choose to share from a person’s note.',
  ],
  [
    'What can Second Brain find on my computer?',
    'It checks familiar locations for a WhatsApp bridge and looks for a saved Outlook sign-in. Finding an app doesn’t give Second Brain access to your account. If several bridges turn up, choose the folder you trust.',
  ],
  [
    'How do I connect WhatsApp or Outlook?',
    'For WhatsApp, use a running verygoodplugins WhatsApp MCP bridge or build one in the app with Git, Go 1.26 or later and a C compiler. To pair a new device, scan the QR code with your phone. For Outlook, enter a Microsoft Entra public client ID and sign in with Microsoft.',
  ],
  [
    'How do I choose people for project notes?',
    'Enter one sender yourself or select Choose people. Second Brain looks at up to 100 incoming messages from the past seven days and lists up to 30 senders. Pick up to eight per collection. Nobody else joins automatically.',
  ],
  [
    'How much of my account can a collection see?',
    'Second Brain uses incoming text from the WhatsApp direct chats you select, or Inbox subjects and previews from the Outlook senders you choose. The unofficial WhatsApp bridge can also sync and store other chats on this computer. Microsoft’s permission covers your whole mailbox. Only link accounts on a device you trust.',
  ],
  [
    'When can an automatic reply go out?',
    'Set up one direct chat at a time. Second Brain recognises a short list of phrases, mostly in English. Strict covers simple thanks. Cautious adds greetings. Balanced also allows acknowledgements, check-ins and simple questions about availability. You can narrow the rules further. Two AI checks must agree, but they can still misread a message. Keep sensitive conversations out of automatic replies.',
  ],
  [
    'How often can Second Brain reply?',
    'The limit per person is one reply every 30 minutes and six in 24 hours. Second Brain skips messages over 20 minutes old, so longer intervals can miss messages. If delivery is uncertain, replies pause. Check WhatsApp on your phone before resuming.',
  ],
  [
    'Can I use Second Brain without AI?',
    'Yes. You can write notes, search by keyword and collect excerpts without AI. Chat setup, automatic replies and AI summaries need Codex or Claude Code. For replies, the provider may receive your rules and up to 100 characters from each eligible message. For summaries, it may receive up to 800 characters per message during the preview and on later runs. Usage charges may apply.',
  ],
  [
    'Can Codex or Claude schedule note updates?',
    'Yes, if your client supports local recurring tasks. Install the Second Brain command-line tool, copy the setup instructions into your client and confirm the schedule there. Check the last run in Second Brain to see what changed. You can also use the built-in timer every 15 or 30 minutes, hourly or daily. Both options need Second Brain running with the right vault open. Second Brain schedules WhatsApp replies separately.',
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
    'How do I search by meaning?',
    'Download a built-in model or connect Ollama or LM Studio. On supported Macs, Apple Intelligence can summarise search results when you ask.',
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
          <Replies />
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
