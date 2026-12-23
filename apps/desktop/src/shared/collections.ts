import type {
  Addition,
  Agent,
  AssistantPlan,
  Audience,
  CollectionKind,
  CollectionSource,
  CollectionSpec,
  Readiness,
  ReplyView,
} from '@brain/core';

export type Preset = { kind: CollectionKind; source: CollectionSource };
export type JobView = {
  id: string;
  spec: CollectionSpec;
  paused: boolean;
  last: number;
  next: number;
  error: string;
  count: number;
  total: number;
  paths: string[];
  hostRun: number;
  handoff: string;
};
export type CollectionView = {
  readiness: Readiness;
  chat: { answer: string; plan: AssistantPlan; ready: boolean; agent: Agent; token: string } | null;
  recipient: { audience: Audience; count: number; accountLabel: string; people: string[] } | null;
  accountLabel: string;
  replies: ReplyView[];
  jobs: JobView[];
  running: string;
  fault: string;
  rules: string;
  rulesKey: string;
  cli: { codex: boolean; claude: boolean };
  contacts: { scope: string; person: string }[] | null;
  connected: string;
  file: string;
  qr: string;
  code: string;
  pairing: string;
  preview: { token: string; spec: CollectionSpec; changes: Addition[]; count: number } | null;
};
export type CollectionAction =
  | {
      type:
        | 'list'
        | 'resetChat'
        | 'useBridge'
        | 'file'
        | 'bridge'
        | 'installBridge'
        | 'pollBridge'
        | 'retryBridge'
        | 'loginPage'
        | 'pollLogin'
        | 'restoreLogin'
        | 'cancel'
        | 'forgetOutlook'
        | 'stopBridge';
    }
  | { type: 'chat'; agent: Agent; message: string }
  | { type: 'recipient'; audience: Audience; rulesKey: string }
  | { type: 'exclude'; id: string; scope: string; kind: 'notes' | 'replies' }
  | { type: 'enableReplies'; rulesKey: string; token: string }
  | { type: 'detect'; outlookOnly?: boolean }
  | { type: 'resumeReplies'; id: string; checked: boolean }
  | { type: 'pauseReplies' | 'removeReplies'; id: string }
  | { type: 'discover'; source: CollectionSource; rulesKey: string }
  | { type: 'approve'; token: string }
  | { type: 'login'; client: string }
  | { type: 'preview'; spec: CollectionSpec; rulesKey: string; id?: string }
  | { type: 'run' | 'pause' | 'resume' | 'remove'; id: string };
