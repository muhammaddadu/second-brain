import type { Addition, CollectionKind, CollectionSource, CollectionSpec } from '@brain/core';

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
  jobs: JobView[];
  running: string;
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
  | { type: 'discover'; source: CollectionSource; rulesKey: string }
  | { type: 'approve'; token: string }
  | { type: 'login'; client: string }
  | { type: 'preview'; spec: CollectionSpec; rulesKey: string; id?: string }
  | { type: 'run' | 'pause' | 'resume' | 'remove'; id: string };
