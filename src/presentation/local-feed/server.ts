import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '../../application/ports/logger';
import { describeError } from '../../application/supervisor';
import type { LocalFeed } from '../../domain/local-feed';

export const LOCAL_FEED_HOST = '127.0.0.1';

export const LOCAL_FEED_PATH = '/v1/ground-handling';

export const LISTEN_RETRY_MS = 30_000;

export type LocalFeedOptions = {
  port: number;
  origins: readonly string[];
  read: () => LocalFeed;
  logger: Logger;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export class LocalFeedServer {
  private listening: number | null = null;
  private warned: string | null = null;

  constructor(private readonly options: LocalFeedOptions) {}

  port(): number | null {
    return this.listening;
  }

  async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return;
    }

    try {
      await this.serve(signal);
    } catch (error) {
      const reason = describeError(error);

      if (reason !== this.warned) {
        this.warned = reason;
        this.options.logger.warn(
          `the browser on this computer gets no live GSX feed, as ${LOCAL_FEED_HOST}:${this.options.port} could not be opened: ${reason}`,
        );
      }

      await (this.options.sleep ?? sleepUnlessAborted)(LISTEN_RETRY_MS, signal);
    }
  }

  private serve(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) =>
        this.handle(request, response),
      );
      server.headersTimeout = 5_000;
      server.requestTimeout = 5_000;

      const stop = (): void => {
        server.close();
        server.closeAllConnections?.();
      };

      server.once('error', (error) => {
        signal.removeEventListener('abort', stop);
        this.listening = null;
        reject(error);
      });

      server.once('close', () => {
        signal.removeEventListener('abort', stop);
        this.listening = null;
        resolve();
      });

      server.listen(this.options.port, LOCAL_FEED_HOST, () => {
        this.listening = (server.address() as AddressInfo).port;
        this.warned = null;
        this.options.logger.info(
          `serving the live GSX feed to MyPreflight in this computer's browser on ${LOCAL_FEED_HOST}:${this.listening}`,
        );
        signal.addEventListener('abort', stop, { once: true });

        if (signal.aborted) {
          stop();
        }
      });
    });
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const origin = request.headers.origin;

    if (
      request.headers.host !== `${LOCAL_FEED_HOST}:${this.listening}` ||
      typeof origin !== 'string' ||
      !this.options.origins.includes(origin)
    ) {
      response.writeHead(403, { 'Cache-Control': 'no-store' }).end();

      return;
    }

    const headers: OutgoingHttpHeaders = {
      'Access-Control-Allow-Origin': origin,
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };

    if ((request.url ?? '').split('?')[0] !== LOCAL_FEED_PATH) {
      response.writeHead(404, headers).end();

      return;
    }

    if (request.method === 'OPTIONS') {
      response
        .writeHead(204, {
          ...headers,
          'Access-Control-Allow-Methods': 'GET',
          'Access-Control-Max-Age': '600',
        })
        .end();

      return;
    }

    if (request.method !== 'GET') {
      response.writeHead(405, { ...headers, Allow: 'GET, OPTIONS' }).end();

      return;
    }

    response
      .writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify(this.options.read()));
  }
}

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);

    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }

    signal.addEventListener('abort', done, { once: true });
  });
}
