import { useEffect, useRef, useState } from 'react';
import { GITHUB_URL } from '../lib/downloads';
import { useTheme } from '../lib/theme';

export function Brand() {
  return (
    <a className="brand" href="#top">
      <span className="courier" aria-hidden />
      Second Brain
    </a>
  );
}

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const paths = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  external: 'M5 19 19 5M6 5h13v13',
  next: 'M4 12h16m-6-6 6 6-6 6',
  menu: 'M3 7h18M3 16h18',
  close: 'M4 4l16 16M4 20 20 4',
  expand: 'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
  question: 'M21 11a9 9 0 0 1-9 9H3l2-4a9 9 0 1 1 16-5M8 10h8M8 14h4',
  audiences:
    'M15 20v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4a3 3 0 0 1 0 6M17 13a5 5 0 0 1 4 5v2',
  library: 'M4 4v16M8 4v16M12 4v16M15 5l5 15',
  preview: 'M3 5h8M3 10h8M3 15h5M11 16l3 3 7-9',
  installed: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  write: 'M15 5l4 4M5 15 17 3a2.8 2.8 0 0 1 4 4L9 19l-6 2z',
  draw: 'M4 17C14 4 1 2 3 13c2 13 10-15 11-3s4 2 7 1M3 21h18',
  find: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0',
  memory:
    'M8 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h2v18M11 12l2 2 4-5',
  graph:
    'M8 11l8-5M8 14l8 4M8 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};

export function Nav() {
  const { theme, toggle } = useTheme();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target)) setOpen(false);
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && !event.target.closest('#links')) dismiss(event);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('click', dismiss);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('click', dismiss);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <header>
      <a href="#main" className="skip">
        Skip to content
      </a>
      <div className="wrap masthead">
        <Brand />
        <button
          ref={trigger}
          className="menu icon"
          type="button"
          aria-controls="links"
          aria-label="Menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? 'close' : 'menu'} />
        </button>
        <nav id="links" aria-label="Main" data-open={open}>
          <a href="#product">Product tour</a>
          <a href="#collections">Collections</a>
          <a href="#replies">Replies</a>
          <a href="#memory">Agent memory</a>
          <a href="#ambient">Note sharing</a>
          <a href="#questions">FAQ</a>
          <a href="#download">Download</a>
        </nav>
        <div className="tools">
          <a href={GITHUB_URL} className="github" aria-label="Second Brain on GitHub">
            <GitHubIcon />
            <span>GitHub</span>
          </a>
          <button
            type="button"
            className="icon"
            onClick={toggle}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </div>
    </header>
  );
}
function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M21 14.5A8.5 8.5 0 1 1 9.5 3a7 7 0 0 0 11.5 11.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.477 2 12c0 4.42 2.865 8.17 6.839 9.49.5.092.682-.217.682-.482 0-.237-.008-.866-.013-1.7-2.782.604-3.369-1.341-3.369-1.341-.454-1.155-1.11-1.463-1.11-1.463-.908-.62.069-.608.069-.608 1.003.07 1.531 1.03 1.531 1.03.892 1.529 2.341 1.087 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.11-4.555-4.943 0-1.091.39-1.984 1.029-2.683-.103-.253-.446-1.27.098-2.647 0 0 .84-.269 2.75 1.025A9.578 9.578 0 0 1 12 6.836c.85.004 1.705.114 2.504.336 1.909-1.294 2.747-1.025 2.747-1.025.546 1.377.203 2.394.1 2.647.64.699 1.028 1.592 1.028 2.683 0 3.842-2.339 4.687-4.566 4.935.359.309.678.919.678 1.852 0 1.336-.012 2.415-.012 2.743 0 .267.18.578.688.48C19.138 20.167 22 16.418 22 12c0-5.523-4.477-10-10-10Z" />
    </svg>
  );
}
