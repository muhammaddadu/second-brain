import { execFile, spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export function externalPower(supplies: { type: string; online: string }[]): boolean {
  // Desktops often have no power supply entries. Never infer AC from a full battery.
  return (
    supplies.length === 0 ||
    supplies.some((s) => ['Mains', 'USB', 'USB_C', 'USB_PD'].includes(s.type) && s.online === '1')
  );
}

async function checkPower(): Promise<boolean> {
  if (process.platform === 'linux') {
    const root = '/sys/class/power_supply';
    const supplies = await Promise.all(
      (await readdir(root)).map(async (name) => {
        const read = async (field: string) =>
          (await readFile(join(root, name, field), 'utf8')).trim();
        return { type: await read('type'), online: await read('online').catch(() => '') };
      }),
    );
    return externalPower(supplies);
  }
  if (process.platform === 'win32' && process.env.SystemRoot) {
    const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await execute(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus.ToString()',
      ],
      { windowsHide: true, timeout: 5000 },
    );
    return stdout.trim() === 'Online';
  }
  return false;
}

// Only called while there is work. No periodic wakeups when the queue is empty.
export function monitorPower(binary: string, change: (allowed: boolean) => void) {
  let stopped = false;
  if (process.platform === 'darwin') {
    const sensor = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    createInterface({ input: sensor.stdout }).on('line', (line) => {
      if (!stopped) change(line === 'ready');
    });
    function unavailable() {
      if (!stopped) change(false);
    }
    sensor.on('error', unavailable);
    sensor.once('exit', unavailable);
    return () => {
      stopped = true;
      sensor.stdin.end();
    };
  }
  let timer: NodeJS.Timeout | undefined;
  async function refresh() {
    const allowed = await checkPower().catch(() => false);
    if (stopped) return;
    timer = setTimeout(refresh, allowed ? 30_000 : 10 * 60_000);
    change(allowed);
  }
  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
