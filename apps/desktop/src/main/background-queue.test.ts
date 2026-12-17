import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { externalPower } from './background-power';
import { backgroundQueue } from './background-queue';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
function setup() {
  const cancel = vi.fn();
  const stop = vi.fn();
  const run = vi.fn((_batch: string[] | null, _done: (success: boolean) => void) => cancel);
  const monitor = vi.fn((_notify: (ready: boolean) => void) => stop);
  const queue = backgroundQueue({ run, monitor });
  queue.ready();
  vi.advanceTimersByTime(15000);
  const power = (ac: boolean) => monitor.mock.calls.at(-1)?.[0](ac);
  const finish = (success = true) => run.mock.calls.at(-1)?.[1](success);
  return { queue, run, cancel, stop, power, finish };
}
it('waits for external power, cancels on unplug and replays an interrupted batch', () => {
  const { queue, run, cancel, power, finish } = setup();
  power(false);
  vi.advanceTimersByTime(600000);
  expect(run).not.toHaveBeenCalled();
  power(true);
  expect(run.mock.calls[0]?.[0]).toBeNull();
  power(false);
  expect(cancel).toHaveBeenCalledOnce();
  finish(false);
  power(true);
  expect(run).toHaveBeenCalledTimes(2);
  queue.close();
  expect(cancel).toHaveBeenCalledTimes(2);
  finish(false);
  vi.runAllTimers();
  expect(run).toHaveBeenCalledTimes(2);
});
it('coalesces repeated saves, keeps edits during inference and leaves no idle timer', () => {
  const { queue, run, stop, power, finish } = setup();
  power(true);
  finish();
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  for (let i = 0; i < 16; i++) queue.changed('Plan.md');
  vi.advanceTimersByTime(15000);
  power(true);
  expect(run.mock.calls[1]?.[0]).toEqual(['Plan.md']);
  queue.changed('Next.md');
  finish();
  vi.advanceTimersByTime(15000);
  expect(run.mock.calls[2]?.[0]).toEqual(['Next.md']);
  finish();
  expect(vi.getTimerCount()).toBe(0);
});
it('backs off after one retry until a new edit', () => {
  const { run, finish, power } = setup();
  power(true);
  finish(false);
  vi.advanceTimersByTime(15000);
  finish(false);
  vi.advanceTimersByTime(600000);
  expect(run).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
it('distinguishes battery-only laptops from AC and desktop systems', () => {
  expect(externalPower([{ type: 'Battery', online: '1' }])).toBe(false);
  expect(externalPower([{ type: 'Mains', online: '1' }])).toBe(true);
  expect(externalPower([])).toBe(true);
});
