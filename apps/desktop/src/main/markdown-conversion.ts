import { MessageChannel, type Worker } from 'node:worker_threads';
import { setMarkdownConverter } from '@brain/core';
import type { Conversion } from './markdown-worker';
import createWorker from './markdown-worker?nodeWorker';

export function useMarkdownWorker() {
  let worker: Worker | undefined;
  function convert(input: string): Promise<unknown[]>;
  function convert(input: unknown[]): Promise<string>;
  function convert(input: string | unknown[]): Promise<string | unknown[]> {
    if (!worker) {
      worker = createWorker({});
      worker.on('error', (error) => console.error('Markdown worker failed', error));
      worker.once('exit', () => {
        worker = undefined;
      });
      worker.unref();
    }
    const { port1, port2 } = new MessageChannel();
    const result = new Promise<string | unknown[]>((resolve, reject) => {
      port1.once('message', (reply: { output: string | unknown[] } | { error: string }) => {
        if ('error' in reply) reject(new Error(reply.error));
        else resolve(reply.output);
        port1.close();
      });
      port1.once('close', () => reject(new Error('Markdown worker stopped')));
    });
    worker.postMessage({ input, port: port2 } satisfies Conversion, [port2]);
    return result;
  }
  setMarkdownConverter({ parse: convert, serialize: convert });
}
