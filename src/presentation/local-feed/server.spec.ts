import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '../../application/ports/logger';
import { LOCAL_FEED_VERSION, type LocalFeed } from '../../domain/local-feed';
import {
  LISTEN_RETRY_MS,
  LOCAL_FEED_HOST,
  LOCAL_FEED_PATH,
  LocalFeedServer,
} from './server';

const MYPREFLIGHT = 'https://app.mypreflight.io';

const FEED: LocalFeed = {
  version: LOCAL_FEED_VERSION,
  flightId: 'b3899775-278e-4496-add1-21385a13d93e',
  gsx: 'connected',
  services: [],
};

type Answer = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

function ask(
  port: number,
  headers: Record<string, string>,
  method = 'GET',
  path = LOCAL_FEED_PATH,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: LOCAL_FEED_HOST,
        port,
        path,
        method,
        headers: { host: `${LOCAL_FEED_HOST}:${port}`, ...headers },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    sent.on('error', reject);
    sent.end();
  });
}

function recording(lines: string[]): Logger {
  const logger: Logger = {
    debug: () => undefined,
    info: (line) => lines.push(`info ${line}`),
    warn: (line) => lines.push(`warn ${line}`),
    error: (line) => lines.push(`error ${line}`),
    child: () => logger,
  };

  return logger;
}

async function started(port = 0) {
  const lines: string[] = [];
  const controller = new AbortController();
  const sleeps: number[] = [];
  const server = new LocalFeedServer({
    port,
    origins: [MYPREFLIGHT],
    read: () => FEED,
    logger: recording(lines),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  const running = server.run(controller.signal);

  for (let tries = 0; server.port() === null && tries < 100; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  return { server, controller, running, lines, sleeps };
}

describe('LocalFeedServer', () => {
  let feed: Awaited<ReturnType<typeof started>>;

  beforeEach(async () => {
    feed = await started();
  });

  afterEach(async () => {
    feed.controller.abort();
    await feed.running;
  });

  const port = (): number => feed.server.port() ?? 0;

  it('serves the feed to MyPreflight’s page, without letting it be cached', async () => {
    const answer = await ask(port(), { origin: MYPREFLIGHT });

    expect(answer.status).toBe(200);
    expect(answer.headers['access-control-allow-origin']).toBe(MYPREFLIGHT);
    expect(answer.headers.vary).toBe('Origin');
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers['content-type']).toBe('application/json');
    expect(JSON.parse(answer.body)).toEqual(FEED);
  });

  it('says where it serves the feed', () => {
    expect(feed.lines).toEqual([
      `info serving the live GSX feed to MyPreflight in this computer's browser on ${LOCAL_FEED_HOST}:${port()}`,
    ]);
  });

  it('answers the browser asking first whether it may read the feed', async () => {
    const answer = await ask(port(), { origin: MYPREFLIGHT }, 'OPTIONS');

    expect(answer.status).toBe(204);
    expect(answer.headers['access-control-allow-origin']).toBe(MYPREFLIGHT);
    expect(answer.headers['access-control-allow-methods']).toBe('GET');
  });

  it.each([
    ['another site', { origin: 'https://example.com' }],
    [
      'a look-alike of MyPreflight',
      { origin: 'https://app.mypreflight.io.example.com' },
    ],
    ['no page at all', {}],
  ])('refuses %s', async (_, headers: Record<string, string>) => {
    const answer = await ask(port(), headers);

    expect(answer.status).toBe(403);
    expect(answer.headers['access-control-allow-origin']).toBeUndefined();
    expect(answer.body).toBe('');
  });

  it.each(['rebound.example.com', 'localhost'])(
    'refuses a request addressed to %s, so a site cannot reach it by pointing a name of its own at this computer',
    async (name) => {
      const answer = await ask(port(), {
        origin: MYPREFLIGHT,
        host: `${name}:${port()}`,
      });

      expect(answer.status).toBe(403);
    },
  );

  it('serves nothing else', async () => {
    expect(
      (await ask(port(), { origin: MYPREFLIGHT }, 'GET', '/')).status,
    ).toBe(404);
    expect((await ask(port(), { origin: MYPREFLIGHT }, 'POST')).status).toBe(
      405,
    );
  });

  it('stops serving once the Transponder stops', async () => {
    const served = port();
    feed.controller.abort();
    await feed.running;

    expect(feed.server.port()).toBeNull();
    await expect(ask(served, { origin: MYPREFLIGHT })).rejects.toThrow();
  });
});

describe('LocalFeedServer on a port already taken', () => {
  let taken: Server;

  beforeEach(async () => {
    taken = createServer();
    await new Promise<void>((resolve) =>
      taken.listen(0, LOCAL_FEED_HOST, resolve),
    );
  });

  afterEach(async () => {
    await new Promise((resolve) => taken.close(resolve));
  });

  it('warns once and waits before trying again, without stopping the Transponder', async () => {
    const port = (taken.address() as AddressInfo).port;
    const { server, controller, running, lines, sleeps } = await started(port);
    await running;
    await server.run(controller.signal);

    expect(server.port()).toBeNull();
    expect(sleeps).toEqual([LISTEN_RETRY_MS, LISTEN_RETRY_MS]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      `warn the browser on this computer gets no live GSX feed, as ${LOCAL_FEED_HOST}:${port} could not be opened`,
    );
  });
});
