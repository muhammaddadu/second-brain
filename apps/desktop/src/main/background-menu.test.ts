import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

async function fixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });
  vi.doMock('node:child_process', () => ({ spawn: () => child }));
  const { showBackgroundMenu } = await import('./background-menu');
  const actions = { ready: vi.fn(), open: vi.fn(), quit: vi.fn(), unavailable: vi.fn() };
  const close = showBackgroundMenu('/native', actions);
  return { child, actions, close };
}

afterEach(() => {
  vi.doUnmock('node:child_process');
  vi.resetModules();
});

it('waits for a complete command and ignores late actions from a dismissed menu', async () => {
  const { actions, child, close } = await fixture();
  child.stdout.write('ready\nop');
  expect(actions.ready).toHaveBeenCalledOnce();
  expect(actions.open).not.toHaveBeenCalled();
  child.stdout.write('en\n');
  expect(actions.open).toHaveBeenCalledOnce();
  close();
  expect(child.stdin.writableEnded).toBe(true);
  child.stdout.write('quit\n');
  child.emit('close');
  expect(actions.quit).not.toHaveBeenCalled();
  expect(actions.unavailable).not.toHaveBeenCalled();
});

it('forwards Quit and signals unexpected menu loss', async () => {
  const { child, actions } = await fixture();
  child.stdout.write('ready\nquit\n');
  expect(actions.quit).toHaveBeenCalledOnce();
  child.emit('close');
  expect(actions.unavailable).toHaveBeenCalledOnce();
});
