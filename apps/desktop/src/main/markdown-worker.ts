/** Load BlockNote and jsdom only on the first conversion, outside Electron's main thread. */
import { type MessagePort, parentPort } from 'node:worker_threads';
import { blocksToMarkdown, markdownToBlocks } from '@brain/core';

export interface Conversion {
  port: MessagePort;
  input: string | unknown[];
}

parentPort?.on('message', async ({ port, input }: Conversion) => {
  try {
    const output =
      typeof input === 'string' ? await markdownToBlocks(input) : await blocksToMarkdown(input);
    port.postMessage({ output });
  } catch (error) {
    port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    port.close();
  }
});
