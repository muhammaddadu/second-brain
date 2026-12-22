import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

interface Actions {
  ready(): void;
  open(): void;
  quit(): void;
  unavailable(): void;
}

/** Only the menu commands cross this pipe. The accessory never sees vault data. */
export function showBackgroundMenu(nativeDir: string, actions: Actions) {
  const child = spawn(join(nativeDir, 'brain-menu'), [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const commands = createInterface({ input: child.stdout });
  let closed = false;
  commands.on('line', (command) => {
    if (closed) return;
    if (command === 'ready' || command === 'open' || command === 'quit') actions[command]();
  });
  child.on('error', (error) => console.error('Menu bar unavailable', error));
  child.once('close', () => {
    if (!closed) actions.unavailable();
  });
  return () => {
    closed = true;
    child.stdin.end();
  };
}
