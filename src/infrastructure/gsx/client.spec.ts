import type { Logger } from '../../application/ports/logger';
import type { GroundService } from '../../domain/ground-services';
import {
  FAST_RETRY_MS,
  GsxClient,
  MAX_LOGGED_FRAME,
  type GsxParking,
  type GsxStand,
  type GsxStatus,
  STEADY_RETRY_MS,
} from './client';
import type {
  GsxSocket,
  GsxSocketEvent,
  GsxSocketEventType,
} from './connection';
import parkedAtGate from './fixtures/parked-at-gate.json';
import boarding from './fixtures/services-boarding.json';
import { SUBSCRIBE_ID } from './probe';

const HELLO = {
  v: 1,
  type: 'hello',
  gsxRunning: true,
  capabilities: ['state', 'services', 'menu', 'gate'],
};

class FakeGsx implements GsxSocket {
  readonly sent: Record<string, unknown>[] = [];
  refuse = false;
  closed = false;

  private readonly listeners = new Map<
    GsxSocketEventType,
    ((event: GsxSocketEvent) => void)[]
  >();

  addEventListener(
    type: GsxSocketEventType,
    listener: (event: GsxSocketEvent) => void,
  ): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    const message = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(message);

    if (message.type === 'subscribe') {
      this.push({ v: 1, type: 'result', id: SUBSCRIBE_ID, ok: true });
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.emit('close', { reason: 'closed' });
  }

  emit(type: GsxSocketEventType, event: GsxSocketEvent = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  push(value: unknown): void {
    this.emit('message', { data: JSON.stringify(value) });
  }
}

type Script = (socket: FakeGsx) => Promise<void> | void;

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function recordingLogger(lines: string[]): Logger {
  const logger: Logger = {
    debug: (message) => lines.push(message),
    info: (message) => lines.push(message),
    warn: (message) => lines.push(message),
    error: (message) => lines.push(message),
    child: () => logger,
  };

  return logger;
}

const holdOpen = (): Promise<void> => new Promise(() => undefined);

function drive(scripts: Script[], logger?: Logger) {
  const controller = new AbortController();
  const delays: number[] = [];
  const statuses: GsxStatus[] = [];
  const services: GroundService[][] = [];
  const stands: GsxStand[] = [];
  const parkings: GsxParking[] = [];
  const sockets: FakeGsx[] = [];

  const client = new GsxClient(
    {
      host: '127.0.0.1',
      port: 8744,
      helloTimeoutMs: 20,
      subscribeTimeoutMs: 20,
      ...(logger === undefined ? {} : { logger }),
      open: () => {
        const socket = new FakeGsx();
        const script = scripts[sockets.length];
        sockets.push(socket);

        queueMicrotask(async () => {
          await script?.(socket);
          await flush();
          await flush();
          socket.close();
        });

        return socket;
      },
      sleep: (ms) => {
        delays.push(ms);

        if (delays.length >= scripts.length) {
          controller.abort();
        }

        return Promise.resolve();
      },
    },
    {
      onStatus: (status) => statuses.push(status),
      onServices: (published) => services.push(published),
      onStand: (stand) => stands.push(stand),
      onParking: (parking) => parkings.push(parking),
    },
  );

  return {
    delays,
    statuses,
    services,
    stands,
    parkings,
    sockets,
    run: () => client.run(controller.signal),
  };
}

const refuse: Script = (socket) => socket.emit('error', { message: 'refused' });

const handshake: Script = (socket) => {
  socket.emit('open');
  socket.push(HELLO);
};

describe('GsxClient, finding GSX', () => {
  it('waits the steady interval when GSX is not there', async () => {
    const driven = drive([refuse]);

    await driven.run();

    expect(driven.delays).toEqual([STEADY_RETRY_MS]);
    expect(driven.statuses).toEqual(['searching']);
  });

  it('keeps trying, so a GSX started later is picked up on its own', async () => {
    const driven = drive([refuse, refuse, handshake]);

    await driven.run();

    expect(driven.sockets).toHaveLength(3);
    expect(driven.statuses).toContain('connected');
  });

  it('subscribes once the handshake advertises the service feed', async () => {
    const driven = drive([handshake]);

    await driven.run();

    expect(driven.sockets[0]?.sent).toEqual([
      { v: 1, type: 'subscribe', id: SUBSCRIBE_ID },
    ]);
    expect(driven.statuses).toContain('connected');
  });

  it('reports a GSX that cannot supply ground services, and does not subscribe', async () => {
    const driven = drive([
      (socket) => {
        socket.emit('open');
        socket.push({ ...HELLO, capabilities: ['menu', 'gate'] });
      },
    ]);

    await driven.run();

    expect(driven.statuses).toContain('unsupported');
    expect(driven.statuses).not.toContain('connected');
    expect(driven.sockets[0]?.sent).toEqual([]);
  });

  it('reports a socket that opens but never says hello as unsupported, not as absent', async () => {
    const driven = drive([(socket) => socket.emit('open')]);

    await driven.run();

    expect(driven.statuses).toContain('unsupported');
  });
});

describe('GsxClient, reading the feed', () => {
  it('reads the services out of a snapshot', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({
          v: 1,
          type: 'snapshot',
          services: boarding.value,
          parking: 'Terminal 4 - Concourse B|Gate 20A',
          airport: { icao: 'KJFK', name: 'Kennedy Intl' },
        });
      },
    ]);

    await driven.run();

    const published = driven.services.at(-2) ?? [];

    expect(published).toHaveLength(12);
    expect(
      published.find((service) => service.id === 'boarding'),
    ).toMatchObject({ state: 'performing', passengers: { done: 1, total: 1 } });
    expect(driven.stands.at(-2)).toEqual({
      airport: 'KJFK',
      parking: 'Terminal 4 - Concourse B|Gate 20A',
    });
  });

  it('replaces the services a patch carries, never merging them', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({
          v: 1,
          type: 'snapshot',
          services: [
            { id: 'Boarding', state: 'performing' },
            { id: 'Catering', state: 'performing' },
          ],
        });
        socket.push({
          v: 1,
          type: 'patch',
          path: '/services',
          value: [{ id: 'Boarding', state: 'completed' }],
        });
      },
    ]);

    await driven.run();

    expect(driven.services.at(-2)).toEqual([
      expect.objectContaining({ id: 'boarding', state: 'completed' }),
    ]);
  });

  it('ignores a frame it cannot read rather than falling over', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.emit('message', { data: '{"truncated"' });
        socket.push({ v: 1, type: 'event', topic: 'startup', model: {} });
        socket.push({
          v: 1,
          type: 'patch',
          path: '/services',
          value: [{ id: 'Boarding', state: 'performing' }],
        });
      },
    ]);

    await driven.run();

    expect(driven.services.at(-2)).toEqual([
      expect.objectContaining({ id: 'boarding' }),
    ]);
  });
});

describe('GsxClient, losing GSX', () => {
  it('forgets what it held and reports GSX as absent when the socket drops', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({
          v: 1,
          type: 'snapshot',
          services: [{ id: 'Boarding', state: 'performing' }],
        });
        socket.close();
      },
    ]);

    await driven.run();

    expect(driven.statuses).toEqual(['connected', 'searching']);
    expect(driven.services.at(-1)).toEqual([]);
    expect(driven.stands.at(-1)).toEqual({ airport: null, parking: null });
  });

  it('reads where GSX has the aircraft parked, with what it says about the gate', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({ v: 1, type: 'snapshot' });

        for (const frame of parkedAtGate.slice(0, 4)) {
          socket.push(frame);
        }
      },
    ]);

    await driven.run();

    expect(driven.parkings.at(-2)).toEqual({
      airport: 'EHAM',
      parking: 'E-Pier => Heavy | Gate E7',
      parked: true,
      gateProperties: [
        'Gate Heavy',
        'SafeDockTS24Screen',
        'jetway',
        'underground fuel',
        'no bus',
        'max wingspan 66m',
        'airlines CAL, CES, CPA, CSN +7',
      ],
    });
  });

  it('reports a new stand before the properties of its gate, which GSX sends next', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({ v: 1, type: 'snapshot' });

        for (const frame of parkedAtGate) {
          socket.push(frame);
        }
      },
    ]);

    await driven.run();

    const [stand, gate] = driven.parkings.slice(-3, -1);

    expect(stand?.parking).toBe('E-Pier => Heavy | Gate E5');
    expect(stand?.gateProperties).toContain('max wingspan 66m');
    expect(gate?.gateProperties).toContain('max wingspan 62m');
  });

  it('does not take an aircraft GSX only has on the ground for a parked one', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({ v: 1, type: 'snapshot' });

        for (const frame of parkedAtGate.slice(0, 4)) {
          socket.push(frame);
        }

        socket.push({ v: 1, type: 'patch', path: '/state', value: 8 });
      },
    ]);

    await driven.run();

    expect(driven.parkings.at(-2)).toMatchObject({
      parking: 'E-Pier => Heavy | Gate E7',
      parked: false,
    });
  });

  it('forgets the parking when the socket drops', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({ v: 1, type: 'snapshot' });

        for (const frame of parkedAtGate.slice(0, 4)) {
          socket.push(frame);
        }

        socket.close();
      },
    ]);

    await driven.run();

    expect(driven.parkings.at(-1)).toEqual({
      airport: null,
      parking: null,
      parked: false,
      gateProperties: [],
    });
  });

  it('retries quickly after a live session drops, which is what an engine restart looks like', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.close();
      },
    ]);

    await driven.run();

    expect(driven.delays).toEqual([FAST_RETRY_MS]);
  });

  it('falls back to the steady interval when the quick retry finds nothing', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.close();
      },
      refuse,
    ]);

    await driven.run();

    expect(driven.delays).toEqual([FAST_RETRY_MS, STEADY_RETRY_MS]);
  });

  it('adopts the state GSX sends on reconnection', async () => {
    const driven = drive([
      (socket) => {
        handshake(socket);
        socket.push({
          v: 1,
          type: 'snapshot',
          services: [{ id: 'Boarding', state: 'performing' }],
        });
        socket.close();
      },
      (socket) => {
        handshake(socket);
        socket.push({
          v: 1,
          type: 'snapshot',
          services: [{ id: 'Refueling', state: 'performing' }],
        });
      },
    ]);

    await driven.run();

    expect(driven.services.at(-2)).toEqual([
      expect.objectContaining({ id: 'refueling' }),
    ]);
  });

  it('waits the steady interval after an unsupported GSX, not the quick one', async () => {
    const driven = drive([
      (socket) => {
        socket.emit('open');
        socket.push({ ...HELLO, capabilities: ['menu'] });
        socket.close();
      },
    ]);

    await driven.run();

    expect(driven.delays).toEqual([STEADY_RETRY_MS]);
  });
});

describe('GsxClient, a GSX that keeps the socket open', () => {
  it('lets go of a GSX that never says hello, and tries again on the steady interval', async () => {
    const driven = drive([
      (socket) => {
        socket.emit('open');

        return holdOpen();
      },
    ]);

    await driven.run();

    expect(driven.statuses).toContain('unsupported');
    expect(driven.sockets[0]?.closed).toBe(true);
    expect(driven.delays).toEqual([STEADY_RETRY_MS]);
  });

  it('stays unsupported between tries, rather than flickering to absent', async () => {
    const withoutFeed: Script = (socket) => {
      socket.emit('open');
      socket.push({ ...HELLO, capabilities: ['menu'] });

      return holdOpen();
    };
    const driven = drive([withoutFeed, withoutFeed]);

    await driven.run();

    expect(driven.statuses).toContain('unsupported');
    expect(driven.statuses).not.toContain('searching');
    expect(driven.delays).toEqual([STEADY_RETRY_MS, STEADY_RETRY_MS]);
  });

  it('picks the feed up once GSX starts offering it on a later try', async () => {
    const driven = drive([
      (socket) => {
        socket.emit('open');
        socket.push({ ...HELLO, gsxRunning: false, capabilities: ['menu'] });

        return holdOpen();
      },
      handshake,
    ]);

    await driven.run();

    expect(driven.sockets[0]?.closed).toBe(true);
    expect(driven.sockets[0]?.sent).toEqual([]);
    expect(driven.statuses.indexOf('connected')).toBeGreaterThan(
      driven.statuses.indexOf('unsupported'),
    );
    expect(driven.sockets[1]?.sent).toEqual([
      { v: 1, type: 'subscribe', id: SUBSCRIBE_ID },
    ]);
  });
});

describe('GsxClient, logging', () => {
  it('says what GSX offered, what it sent and when it went away', async () => {
    const lines: string[] = [];
    const driven = drive(
      [
        (socket) => {
          handshake(socket);
          socket.push({ v: 1, type: 'patch', path: '/parking', value: 'A1' });
        },
      ],
      recordingLogger(lines),
    );

    await driven.run();

    expect(lines).toEqual(
      expect.arrayContaining([
        'connecting to GSX at ws://127.0.0.1:8744/',
        'GSX hello: offers state, services, menu, gate, GSX running',
        'subscribing to the GSX feed',
        expect.stringMatching(/^GSX answered subscribe: ok /),
        expect.stringMatching(/^GSX patch parking: .*"A1"/),
        'GSX closed the connection: closed',
      ]),
    );
  });

  it('says why it gave up on a GSX without the service feed', async () => {
    const lines: string[] = [];
    const driven = drive(
      [
        (socket) => {
          socket.emit('open');
          socket.push({ ...HELLO, gsxRunning: false, capabilities: ['menu'] });
        },
      ],
      recordingLogger(lines),
    );

    await driven.run();

    expect(lines).toEqual(
      expect.arrayContaining([
        'GSX hello: offers menu, GSX not running',
        'GSX does not offer "services" yet, closing the connection',
      ]),
    );
  });

  it('says when GSX could not be reached', async () => {
    const lines: string[] = [];
    const driven = drive([refuse], recordingLogger(lines));

    await driven.run();

    expect(lines).toContainEqual(
      expect.stringMatching(/did not answer.*refused — retrying in 20s$/),
    );
  });

  it('leaves what it does not keep out of the log', async () => {
    const lines: string[] = [];
    const driven = drive(
      [
        (socket) => {
          handshake(socket);
          socket.push({
            v: 1,
            type: 'snapshot',
            parking: 'A1',
            statusHtml: '<div>boarding</div>',
            commandIconsSvg: ['<svg></svg>'],
          });
          socket.push({
            v: 1,
            type: 'patch',
            path: '/statusHtml',
            value: '<div>boarding 2/180</div>',
          });
          socket.push({
            v: 1,
            type: 'patch',
            path: '/handlerData',
            value: { aircraft: {} },
          });
        },
      ],
      recordingLogger(lines),
    );

    await driven.run();

    expect(lines).toContain(
      'GSX snapshot: {"v":1,"type":"snapshot","parking":"A1"}',
    );
    expect(lines.filter((line) => line.startsWith('GSX patch'))).toEqual([]);
  });

  it('cuts a frame too long for the log', async () => {
    const lines: string[] = [];
    const driven = drive(
      [
        (socket) => {
          handshake(socket);
          socket.push({
            v: 1,
            type: 'patch',
            path: '/parking',
            value: 'x'.repeat(MAX_LOGGED_FRAME + 5_000),
          });
        },
      ],
      recordingLogger(lines),
    );

    await driven.run();

    const patch = lines.find((line) => line.startsWith('GSX patch parking'));
    expect(patch).toMatch(/… \(\d+ characters\)$/);
    expect(patch?.length).toBeLessThan(MAX_LOGGED_FRAME + 100);
  });

  it('keeps a whole turnaround in one line', async () => {
    const lines: string[] = [];
    const driven = drive(
      [
        (socket) => {
          handshake(socket);
          socket.push({
            v: 1,
            type: 'patch',
            path: '/services',
            value: boarding.value,
          });
        },
      ],
      recordingLogger(lines),
    );

    await driven.run();

    const patch = lines.find((line) => line.startsWith('GSX patch services'));
    expect(patch).not.toContain('characters)');
  });
});
