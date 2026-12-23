import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  analyse,
  askAgent,
  type Bridge,
  bridgeAccount,
  bridgeChanges,
  bridgeDirectory,
  bridgeIdentity,
  bridgeRows,
  bridgeStatus,
  CollectionError,
  type CollectionSource,
  type CollectionSpec,
  CollectionStore,
  captureAudience,
  collectionRules,
  converse,
  detectSetup,
  digest,
  feedContacts,
  ManagedBridge,
  matchesAudience,
  microsoftAccount,
  microsoftToken,
  outlookContacts,
  type Plan,
  ReplyStore,
  readFeed,
  readOutlook,
  replyWindow,
  runnerReady,
  type Snapshot,
  sameDirectory,
  sampleEntries,
  sendDirectReply,
  startOutlook,
  type Vault,
  vaultKey,
} from '@brain/core';
import { readClientConfig, writeClientConfig } from '@brain/core/hook-install';
import { app, dialog, safeStorage, shell } from 'electron';
import type { CollectionAction, CollectionView } from '../shared/collections';

type Login = { client: string; account: string; name: string; refresh: string };
const reconnect = 'Sign in to Outlook again with the original account.';
const bridgeHelp = 'Open the WhatsApp bridge, then reconnect or scan a new code.';
const unavailable =
  'Secure storage unavailable. Unlock the OS keychain or configure a Linux secret service.';
const authError = () => new CollectionError(reconnect);
async function secure() {
  if (
    !(await safeStorage.isAsyncEncryptionAvailable()) ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw new CollectionError(unavailable);
}

class Outlook {
  private pending?:
    | {
        client: string;
        device: string;
        code: string;
        expires: number;
        next: number;
        interval: number;
      }
    | undefined;
  name = '';
  constructor(readonly path: string) {}
  get code() {
    return this.pending && this.pending.expires > Date.now() ? this.pending.code : '';
  }
  cancel() {
    this.pending = undefined;
  }
  async begin(client: string) {
    await secure();
    const device = await startOutlook(client);
    this.pending = {
      client,
      device: device.device_code,
      code: device.user_code,
      expires: Date.now() + 1000 * device.expires_in,
      next: 0,
      interval: Math.max(10, device.interval ?? 5) * 1000,
    };
  }
  async save(data: Login, old: string | null) {
    await secure();
    const bytes = await safeStorage.encryptStringAsync(JSON.stringify(data));
    await writeClientConfig(this.path, old, bytes.toString('base64'));
    this.name = data.name;
  }
  async poll() {
    const p = this.pending;
    if (!p || p.expires < Date.now()) throw authError();
    if (p.next > Date.now()) return;
    p.next = Date.now() + p.interval;
    const result = await microsoftToken(p.client, p.device);
    if (!result) return;
    if (!result.refresh_token) throw authError();
    const info = await microsoftAccount(result.access_token);
    if (this.pending !== p) throw authError();
    await this.save(
      { client: p.client, ...info, refresh: result.refresh_token },
      await readClientConfig(this.path),
    );
    this.cancel();
  }
  async forget() {
    this.cancel();
    await writeClientConfig(this.path, await readClientConfig(this.path), '');
    this.name = '';
  }
  private async saved() {
    const stored = await readClientConfig(this.path);
    if (!stored) throw authError();
    await secure();
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'));
    const login: Login = JSON.parse(result);
    return { stored, login };
  }
  async restore() {
    this.name = (await this.saved()).login.name;
  }
  private async access(expected: string) {
    const { login, stored } = await this.saved();
    if (expected ? login.account !== expected : !this.name || this.name !== login.name)
      throw authError();
    const token = await microsoftToken(login.client, login.refresh, true);
    if (!token) throw authError();
    if (token.refresh_token) await this.save({ ...login, refresh: token.refresh_token }, stored);
    const current = await microsoftAccount(token.access_token);
    if (current.account !== login.account) throw authError();
    return { account: current.account, token: token.access_token };
  }
  async contacts(since: number) {
    const { token, account } = await this.access('');
    return { account, contacts: await outlookContacts(token, since) };
  }
  async read(spec: CollectionSpec, since: number, expected: string) {
    const { token, account } = await this.access(expected);
    return {
      account,
      entries: await readOutlook(token, spec.scope, since),
    };
  }
}

export class LivingCollections {
  private active = true;
  private busy = '';
  private plan: Plan | null = null;
  private token = '';
  private file = '';
  private bridge: Bridge | undefined;
  private pairing = '';
  private qr = '';
  private managed: ManagedBridge;
  private outlook: Promise<Outlook>;
  private store: Promise<CollectionStore>;
  private cli: Promise<{ codex: boolean; claude: boolean }> | undefined;
  private fault = '';
  private replies: Promise<ReplyStore>;
  private readiness: CollectionView['readiness'] = {
    whatsapp: 'checking',
    managed: false,
    build: false,
    outlook: 'missing',
  };
  private chat: CollectionView['chat'] = null;
  private chatRules = '';
  private expires = 0;
  private recipient: CollectionView['recipient'] = null;
  private snapshot: Snapshot | undefined;
  private account = '';
  private binding = '';
  private resetChat() {
    this.chat = null;
    this.snapshot = undefined;
    this.recipient = null;
    this.account = '';
    this.binding = '';
    this.chatRules = '';
    this.expires = 0;
  }
  private async connect(directory: string): Promise<Bridge> {
    if (!this.active) throw new CollectionError(bridgeHelp);
    if (directory !== this.managed.directory) return { directory, port: 8080 };
    const bridge = await this.managed.ensure(false);
    if (!this.active) {
      this.managed.stop();
      throw new CollectionError(bridgeHelp);
    }
    return bridge;
  }
  private async linked(bridge: Bridge) {
    const status = await bridgeStatus(bridge);
    if (!status.connected || !status.paired) throw new CollectionError(bridgeHelp);
    return bridgeAccount(bridge);
  }
  private async checkRecipient() {
    if (
      !this.bridge ||
      !this.recipient ||
      this.bridge.directory !== this.binding ||
      (await this.linked(this.bridge)) !== this.account ||
      this.chatRules !== digest(await collectionRules(this.vault)) ||
      !this.active
    )
      throw new CollectionError('Start over and confirm the WhatsApp connection and vault rules.');
    return this.recipient;
  }
  private async draft(action: Extract<CollectionAction, { type: 'chat' }>) {
    const { agent, message } = action;
    const key = digest(await collectionRules(this.vault));
    if (this.chat) {
      this.chat.ready = false;
      this.chat.token = randomUUID();
      if (this.chatRules !== key || agent !== this.chat.agent)
        throw new CollectionError('Start over to change assistant or review new vault rules.');
    }
    const result = await converse(
      askAgent,
      agent,
      this.chat?.plan ?? null,
      message,
      '',
      this.chat?.answer,
    );
    if (!this.active || key !== digest(await collectionRules(this.vault)))
      throw new CollectionError('Review the new rules and start again.');
    if (this.recipient && result.plan.mode !== 'replies')
      throw new CollectionError('Start over to set up notes for another person.');
    this.chatRules = key;
    this.expires = Date.now() + 600000;
    this.chat = { ...result, agent, token: randomUUID() };
  }
  private discovery:
    | {
        source: CollectionSource;
        account: string;
        label?: string;
        contacts: CollectionView['contacts'];
      }
    | undefined;
  private async discover(source: CollectionSource, rulesKey: string) {
    this.discovery = undefined;
    this.plan = null;
    if (digest(await collectionRules(this.vault)) !== rulesKey)
      throw new CollectionError('Review the latest vault rules first.');
    const since = Date.now() - 7 * 86400000;
    if (source === 'file' && this.file) {
      this.discovery = {
        source,
        account: digest(this.file),
        contacts: feedContacts(await readFeed(this.file), since),
      };
    } else if (source === 'outlook') {
      this.discovery = { source, ...(await (await this.outlook).contacts(since)) };
    } else if (source === 'whatsapp' && this.bridge) {
      if (!(await bridgeStatus(this.bridge)).connected) throw new CollectionError(bridgeHelp);
      const { account, label } = await bridgeIdentity(this.bridge);
      const contacts = await bridgeDirectory(this.bridge, account);
      if (account !== (await bridgeAccount(this.bridge))) throw new CollectionError(bridgeHelp);
      this.discovery = { source, account, label, contacts };
    } else throw new CollectionError('Connect a source before finding senders.');
  }
  constructor(private vault: Vault) {
    const profile = app.getPath('userData');
    this.managed = new ManagedBridge(profile);
    this.outlook = vaultKey(vault).then((key) => new Outlook(join(profile, `outlook-${key}.enc`)));
    this.replies = ReplyStore.open(profile, vault, {
      current: () => this.active,
      now: () => Date.now(),
      connect: (directory) => this.connect(directory),
      account: (b) => this.linked(b),
      confirmAccount: async (b) => {
        await (await this.store).list();
        return bridgeAccount(b);
      },
      changes: bridgeChanges,
      context: async (account, scope, text) => (await this.store).context(account, scope, text),
      window: replyWindow,
      send: sendDirectReply,
      ask: askAgent,
    });
    this.store = CollectionStore.open(profile, vault, {
      current: () => this.active,
      now: Date.now,
      analyse,
      directory: async (binding, account, since) => {
        const bridge = await this.connect(binding);
        if ((await this.linked(bridge)) !== account) throw new CollectionError(bridgeHelp);
        const rows =
          since === undefined
            ? await bridgeDirectory(bridge, account)
            : await bridgeChanges(bridge, account, since);
        if (account !== (await bridgeAccount(bridge))) throw new CollectionError(bridgeHelp);
        return rows;
      },
      read: (...args) => this.read(...args),
    });
  }
  close() {
    this.active = false;
    this.resetChat();
    this.managed.stop();
    this.plan = null;
    this.qr = '';
  }
  private async read(
    spec: CollectionSpec,
    binding: string,
    since: number,
    expected: string,
    newAfter?: number,
  ) {
    if (spec.source === 'sample')
      return { account: 'example', entries: sampleEntries(Date.now() - 1000) };
    if (spec.source === 'file') {
      if (!binding) throw new CollectionError('Choose a JSON feed first.');
      try {
        return { account: digest(binding), entries: await readFeed(binding) };
      } catch {
        throw new CollectionError(
          'Check the original JSON file. Use an array of id, at, sender and text strings under 2 MB.',
        );
      }
    }
    if (spec.source === 'outlook') return (await this.outlook).read(spec, since, expected);
    if (!binding) throw new CollectionError('Connect your WhatsApp bridge first.');
    try {
      const bridge = await this.connect(binding);
      if (!(await bridgeStatus(bridge)).connected) throw new CollectionError(bridgeHelp);
      const account = await bridgeAccount(bridge);
      if (expected && expected !== account)
        throw new CollectionError('Reconnect the original WhatsApp account.');
      const entries = await bridgeRows(bridge, spec.scope, since, account, newAfter);
      if (account !== (await bridgeAccount(bridge))) throw new CollectionError(bridgeHelp);
      return { account, entries };
    } catch (e) {
      throw e instanceof CollectionError ? e : new CollectionError(bridgeHelp);
    }
  }
  async tick() {
    if (this.busy || !this.active) return;
    this.busy = 'Checking schedule';
    try {
      await (await this.store).list();
      await (await this.replies).tick();
      await (await this.store).tick();
      this.fault = '';
    } catch (e) {
      this.fault =
        e instanceof CollectionError
          ? e.message
          : 'Schedules unavailable. Check the desktop profile.';
    } finally {
      this.busy = '';
    }
  }
  private async status(retry: boolean) {
    if (!this.bridge) throw new CollectionError('Choose a WhatsApp bridge directory.');
    this.qr = '';
    try {
      const status = await bridgeStatus(this.bridge, retry);
      this.pairing = status.connected ? 'connected' : status.state;
      this.qr = status.connected ? '' : (status.qrCode ?? '');
    } catch {
      this.pairing = 'disconnected';
      throw new CollectionError(bridgeHelp);
    }
  }
  private async view(): Promise<CollectionView> {
    let fault = this.fault;
    let rules = '';
    let jobs: CollectionView['jobs'] = [];
    let replies: CollectionView['replies'] = [];
    try {
      rules = await collectionRules(this.vault);
      jobs = await (await this.store).list();
    } catch {
      fault = 'Checks stopped. Restore the vault rules or collection schedule from a backup.';
    }
    try {
      replies = (await this.replies).list();
    } catch {
      fault = 'Reply checks stopped. Restore the reply schedule in the desktop profile.';
    }
    const login = await this.outlook;
    this.cli = Promise.all([runnerReady('codex'), runnerReady('claude')]).then(
      ([codex, claude]) => ({ codex, claude }),
    );
    if (this.plan && Date.now() > this.plan.expires) this.plan = null;
    const preview = this.plan
      ? {
          token: this.token,
          spec: this.plan.job.spec,
          count: this.plan.job.count,
          changes: this.plan.patches.map(({ path, create, lines, title, references }) => ({
            path,
            create,
            lines,
            title,
            references,
          })),
        }
      : null;
    return {
      preview,
      chat: structuredClone(this.chat),
      recipient: structuredClone(this.recipient),
      readiness: this.readiness,
      replies,
      fault,
      cli: await this.cli,
      jobs,
      running: this.busy,
      rules,
      rulesKey: digest(rules),
      contacts: this.discovery?.contacts ?? null,
      accountLabel: this.discovery?.label ?? this.recipient?.accountLabel ?? '',
      connected: login.name,
      file: basename(this.file),
      qr: this.qr,
      code: login.code,
      pairing: this.pairing,
    };
  }
  async handle(action: CollectionAction) {
    try {
      if (!this.active) throw new CollectionError('Reopen this vault.');
      if (action.type === 'list') return await this.view();
      if (action.type === 'exclude') {
        if (action.kind === 'replies') (await this.replies).exclude(action.id, action.scope);
        else if (action.kind === 'notes') await (await this.store).exclude(action.id, action.scope);
        return this.view();
      }
      if (action.type === 'pauseReplies' || action.type === 'removeReplies') {
        await (await this.replies).change(
          action.id,
          action.type === 'pauseReplies' ? 'pause' : 'remove',
        );
        return this.view();
      }
      if (this.busy)
        throw new CollectionError('A collection is busy. Wait a moment and try again.');
      this.busy = action.type;
      try {
        await this.dispatch(action);
      } finally {
        this.busy = '';
      }
      if (!this.active) throw new CollectionError('The active vault changed.');
      return await this.view();
    } catch (error) {
      throw new Error(
        error instanceof CollectionError
          ? error.message
          : 'Could not finish. Check the connection, vault and secure storage, then retry.',
      );
    }
  }
  private async dispatch(action: CollectionAction) {
    const login = await this.outlook;
    const store = await this.store;
    const replies = await this.replies;
    if (
      this.recipient &&
      [
        'detect',
        'bridge',
        'installBridge',
        'retryBridge',
        'discover',
        'stopBridge',
        'file',
        'login',
        'approve',
      ].includes(action.type)
    )
      throw new CollectionError('Start over to choose another person or connection.');

    if (
      [
        'file',
        'bridge',
        'installBridge',
        'login',
        'restoreLogin',
        'stopBridge',
        'forgetOutlook',
        'cancel',
        'approve',
      ].includes(action.type)
    )
      this.discovery = undefined;
    switch (action.type) {
      case 'detect': {
        this.plan = null;
        this.discovery = undefined;
        this.qr = '';
        this.pairing = '';
        this.bridge = undefined;
        const result = await detectSetup({
          home: homedir(),
          managedDirectory: this.managed.directory,
          running: this.managed.running,
          saved: [...(await store.savedBridges()), ...replies.savedBridges()],
          outlookFile: login.path,
          outlookOnly: action.outlookOnly === true,
        });
        this.readiness = result.readiness;
        this.bridge = result.bridge;
        if (this.readiness.whatsapp === 'connected') this.pairing = 'connected';
        return;
      }
      case 'useBridge':
        return this.status(this.readiness.whatsapp === 'paired');
      case 'resetChat':
        this.resetChat();
        this.discovery = undefined;
        this.qr = '';
        return;
      case 'chat':
        return this.draft(action);
      case 'recipient': {
        const current = this.discovery;
        if (
          !current?.contacts ||
          !current.label ||
          this.recipient ||
          !this.bridge ||
          !this.chat?.ready ||
          this.chat.plan.mode !== 'replies' ||
          current.source !== 'whatsapp' ||
          this.chatRules !== action.rulesKey ||
          action.rulesKey !== digest(await collectionRules(this.vault)) ||
          (await this.linked(this.bridge)) !== current.account
        )
          throw new CollectionError(
            'Choose direct chats on the connected account and check the rules.',
          );
        const snapshot = captureAudience(
          action.audience,
          current.contacts,
          current.account,
          current.label,
          Date.now(),
        );
        const { audience } = snapshot;
        const eligible = matchesAudience(snapshot, current.account);
        const selected = current.contacts.filter((c) => eligible(c.scope));
        const people =
          audience.mode === 'selected'
            ? selected.map((c) => `${c.person} · +${c.scope.split('@')[0]}`)
            : [];
        this.account = current.account;
        this.binding = this.bridge.directory;
        this.snapshot = snapshot;
        this.recipient = { audience, accountLabel: current.label, count: selected.length, people };
        this.discovery = undefined;
        this.chat.token = randomUUID();
        this.expires = Date.now() + 600000;
        return;
      }
      case 'enableReplies': {
        const chat = this.chat;
        if (
          !chat?.ready ||
          chat.plan.mode !== 'replies' ||
          action.token !== chat.token ||
          this.chatRules !== action.rulesKey ||
          Date.now() > this.expires
        )
          throw new CollectionError('This review expired. Check your plan again in chat.');
        const { audience, people } = await this.checkRecipient();
        const snapshot = this.snapshot;
        if (
          !this.bridge ||
          !snapshot ||
          !sameDirectory(snapshot, await bridgeDirectory(this.bridge, this.account), this.account)
        )
          throw new CollectionError(
            'Your contact list changed. Start over and check who is included.',
          );
        const scope =
          audience.mode === 'selected' && audience.include.length === 1
            ? (audience.include[0] ?? 'all')
            : 'all';
        const person =
          scope === 'all' ? 'Direct chats' : (people[0]?.split(' · +')[0] ?? 'Contact');
        await replies.enable(
          {
            snapshot,
            agent: chat.agent,
            plan: chat.plan,
            scope,
            person,
            account: this.account,
            binding: this.binding,
            rulesKey: this.chatRules,
          },
          async () => {
            const { response } = await dialog.showMessageBox({
              type: 'warning',
              message: 'Replace the reply schedule in another vault?',
              detail:
                'A schedule in another vault covers one or more of these contacts. This replaces that entire schedule. Check your phone for any recent replies. Replacing the schedule removes the old rules and starts fresh here. The daily limit and delivery history still apply.',
              buttons: ['Cancel', 'Replace schedule'],
              defaultId: 0,
              cancelId: 0,
            });
            return response === 1 && this.active && Date.now() <= this.expires;
          },
        );
        this.resetChat();
        this.bridge = undefined;
        this.qr = '';
        this.pairing = '';
        return;
      }
      case 'resumeReplies':
        return replies.change(action.id, 'resume', action.checked);
      case 'restoreLogin':
        return login.restore();
      case 'discover':
        return this.discover(action.source, action.rulesKey);
      case 'cancel':
        this.resetChat();
        this.plan = null;
        this.file = '';
        this.qr = '';
        this.bridge = undefined;
        this.pairing = '';
        login.cancel();
        this.cli = undefined;
        return;
      case 'file': {
        const pick = await dialog.showOpenDialog({
          title: 'Choose a local message feed',
          properties: ['openFile'],
          filters: [{ name: 'JSON feed', extensions: ['json'] }],
        });
        if (pick.filePaths[0]) {
          this.file = pick.filePaths[0];
          this.plan = null;
        }
        return;
      }
      case 'login':
        this.plan = null;
        return login.begin(action.client);
      case 'loginPage':
        if (login.code) await shell.openExternal('https://microsoft.com/devicelogin');
        return;
      case 'pollLogin':
        return login.poll();
      case 'forgetOutlook':
        this.plan = null;
        return login.forget();
      case 'bridge': {
        const pick = await dialog.showOpenDialog({
          title: 'Choose the whatsapp-bridge folder containing store',
          properties: ['openDirectory'],
        });
        if (!pick.filePaths[0]) return;
        this.plan = null;
        this.bridge = await this.connect(pick.filePaths[0]);
        return this.status(false);
      }
      case 'installBridge':
        this.plan = null;
        this.bridge = await this.managed.ensure(true);
        if (!this.active) {
          this.managed.stop();
          return;
        }
        return this.status(false);
      case 'pollBridge':
      case 'retryBridge':
        return this.status(action.type === 'retryBridge');
      case 'stopBridge': {
        for (const j of replies.list()) await replies.change(j.id, 'pause');
        const jobs = await store.list();
        for (const j of jobs)
          if (j.spec.source === 'whatsapp' && !j.paused) await store.change(j.id, 'pause');
        this.plan = null;
        this.managed.stop();
        this.qr = '';
        this.pairing = '';
        this.bridge = undefined;
        return;
      }
      case 'preview': {
        this.plan = null;
        const { spec, id, rulesKey } = action;
        const binding =
          spec.source === 'file'
            ? this.file
            : spec.source === 'whatsapp'
              ? (this.bridge?.directory ?? '')
              : '';
        const current = this.discovery;
        const snapshot =
          spec.audience &&
          !id &&
          current?.source === 'whatsapp' &&
          current.contacts &&
          current.label
            ? captureAudience(
                spec.audience,
                current.contacts,
                current.account,
                current.label,
                Date.now(),
              )
            : undefined;
        this.plan = await store.preview(
          spec,
          rulesKey,
          binding,
          id,
          current?.source === spec.source
            ? current.account
            : spec.source === 'whatsapp' && !id && this.bridge
              ? await this.linked(this.bridge)
              : '',
          snapshot,
        );
        this.token = randomUUID();
        return;
      }
      case 'approve':
        if (!this.plan || action.token !== this.token)
          throw new CollectionError('Preview again before approving.');
        await store.approve(this.plan);
        this.plan = null;
        this.file = '';
        this.qr = '';
        this.bridge = undefined;
        this.pairing = '';
        return;
      case 'run':
        return store.run(action.id, 'manual');
      case 'pause':
      case 'resume':
      case 'remove':
        return store.change(action.id, action.type);
    }
  }
}
