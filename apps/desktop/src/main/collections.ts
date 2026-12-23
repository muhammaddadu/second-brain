import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import {
  analyse,
  type Bridge,
  bridgeAccount,
  bridgeContacts,
  bridgeRows,
  bridgeStatus,
  CollectionError,
  type CollectionSource,
  type CollectionSpec,
  CollectionStore,
  collectionRules,
  digest,
  feedContacts,
  ManagedBridge,
  microsoftAccount,
  microsoftToken,
  outlookContacts,
  type Plan,
  readFeed,
  readOutlook,
  runnerReady,
  sampleEntries,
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
  constructor(private path: string) {}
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
  private discovery:
    | { source: CollectionSource; account: string; contacts: CollectionView['contacts'] }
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
      const account = await bridgeAccount(this.bridge);
      const contacts = await bridgeContacts(this.bridge, since);
      if (account !== (await bridgeAccount(this.bridge))) throw new CollectionError(bridgeHelp);
      this.discovery = { source, account, contacts };
    } else throw new CollectionError('Connect a source before finding senders.');
  }
  constructor(private vault: Vault) {
    const profile = app.getPath('userData');
    this.managed = new ManagedBridge(profile);
    this.outlook = vaultKey(vault).then((key) => new Outlook(join(profile, `outlook-${key}.enc`)));
    this.store = CollectionStore.open(profile, vault, {
      current: () => this.active,
      now: Date.now,
      analyse,
      read: (...args) => this.read(...args),
    });
  }
  close() {
    this.active = false;
    this.managed.stop();
    this.plan = null;
    this.qr = '';
  }
  private async read(spec: CollectionSpec, binding: string, since: number, expected: string) {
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
      const bridge =
        binding === this.managed.directory
          ? await this.managed.ensure(false)
          : { directory: binding, port: 8080 };
      if (!(await bridgeStatus(bridge)).connected) throw new CollectionError(bridgeHelp);
      const account = await bridgeAccount(bridge);
      if (expected && expected !== account)
        throw new CollectionError('Reconnect the original WhatsApp account.');
      const entries = await bridgeRows(bridge, spec.scope, since);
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
    const rules = await collectionRules(this.vault);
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
      cli: await this.cli,
      jobs: await (await this.store).list(),
      running: this.busy || this.fault,
      rules,
      rulesKey: digest(rules),
      contacts: this.discovery?.contacts ?? null,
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
      case 'restoreLogin':
        return login.restore();
      case 'discover':
        return this.discover(action.source, action.rulesKey);
      case 'cancel':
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
        this.bridge = { directory: pick.filePaths[0], port: 8080 };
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
        this.plan = await store.preview(
          spec,
          rulesKey,
          binding,
          id,
          this.discovery?.source === spec.source ? this.discovery.account : '',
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
