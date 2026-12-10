import type { Logger } from '../../application/ports/logger';
import type { GroundService } from '../../domain/ground-services';
import {
  GsxConnection,
  type GsxFrame,
  type SocketOpener,
  gsxUrl,
} from './connection';
import { type DecodedFrame, decode } from './frames';
import { subscribeRequest, SUBSCRIBE_ID } from './probe';
import { readServices } from './services.reader';
import { DISCARDED_KEYS, GsxState } from './state';

export const REQUIRED_CAPABILITY = 'services';

export const HELLO_TIMEOUT_MS = 5_000;

export const SUBSCRIBE_TIMEOUT_MS = 5_000;

export const FAST_RETRY_MS = 1_000;

export const STEADY_RETRY_MS = 20_000;

export const CLOSE_TIMEOUT_MS = 1_000;

export const MAX_LOGGED_FRAME = 20_000;

export type GsxStatus = 'searching' | 'connected' | 'unsupported';

export const GSX_PARKED_STATE = 5;

export type GsxStand = {
  airport: string | null;
  parking: string | null;
};

export type GsxParking = {
  airport: string | null;
  parking: string | null;
  parked: boolean;
  gateProperties: string[];
};

export type GsxClientHandlers = {
  onStatus: (status: GsxStatus) => void;
  onServices: (services: GroundService[]) => void;
  onStand: (stand: GsxStand) => void;
  onParking?: (parking: GsxParking) => void;
};

export type GsxClientOptions = {
  host: string;
  port: number;
  open?: SocketOpener;
  sleep?: (ms: number) => Promise<void>;
  helloTimeoutMs?: number;
  subscribeTimeoutMs?: number;
  logger?: Logger;
};

type Session = {
  supported: boolean;
  closed: Promise<void>;
};

export class GsxClient {
  private readonly state = new GsxState();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: Logger | null;

  constructor(
    private readonly options: GsxClientOptions,
    private readonly handlers: GsxClientHandlers,
  ) {
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger ?? null;
  }

  async run(signal: AbortSignal): Promise<void> {
    let delayMs = STEADY_RETRY_MS;

    while (!signal.aborted) {
      delayMs = await this.attempt(signal);

      if (signal.aborted) {
        return;
      }

      await this.sleep(delayMs);
    }
  }

  private async attempt(signal: AbortSignal): Promise<number> {
    const url = gsxUrl(this.options.host, this.options.port);
    const connection = new GsxConnection(url, this.options.open);

    let session: Session;

    this.logger?.debug(`connecting to GSX at ${url}`);

    try {
      session = await this.open(connection, signal);
    } catch (error) {
      this.logger?.debug(
        `${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')} — retrying in ${seconds(STEADY_RETRY_MS)}`,
      );
      this.forget();

      return STEADY_RETRY_MS;
    }

    await session.closed;
    this.forget(session.supported ? 'searching' : 'unsupported');

    const delayMs = session.supported ? FAST_RETRY_MS : STEADY_RETRY_MS;
    this.logger?.debug(`connecting to GSX again in ${seconds(delayMs)}`);

    return delayMs;
  }

  private async open(
    connection: GsxConnection,
    signal: AbortSignal,
  ): Promise<Session> {
    let settleHello: ((capabilities: string[]) => void) | null = null;
    let settleSubscribe: (() => void) | null = null;
    let settleClosed: (() => void) | null = null;

    const hello = new Promise<string[]>((resolve) => {
      settleHello = resolve;
    });
    const subscribed = new Promise<void>((resolve) => {
      settleSubscribe = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      settleClosed = resolve;
    });

    await connection.connect({
      onFrame: (frame) => {
        const decoded = decode(frame);

        this.logFrame(frame, decoded);

        if (decoded.kind === 'hello') {
          settleHello?.(decoded.capabilities);

          return;
        }

        if (decoded.kind === 'result' && decoded.id === SUBSCRIBE_ID) {
          settleSubscribe?.();

          return;
        }

        if (decoded.kind === 'snapshot') {
          this.state.replaceAll(decoded.state);
          this.publish();

          return;
        }

        if (decoded.kind === 'patch') {
          this.state.replace(decoded.key, decoded.value);
          this.publish();
        }
      },
      onClosed: (reason) => {
        this.logger?.debug(
          reason === ''
            ? 'GSX closed the connection'
            : `GSX closed the connection: ${reason}`,
        );
        settleClosed?.();
      },
    });

    this.logger?.debug('GSX opened the connection, waiting for its hello');

    const abort = (): void => connection.disconnect();
    signal.addEventListener('abort', abort, { once: true });
    void closed.then(() => signal.removeEventListener('abort', abort));

    const capabilities = await within(
      hello,
      this.options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
    );

    if (capabilities === null || !capabilities.includes(REQUIRED_CAPABILITY)) {
      this.logger?.debug(
        capabilities === null
          ? `GSX sent no hello within ${seconds(this.options.helloTimeoutMs ?? HELLO_TIMEOUT_MS)}, closing the connection`
          : `GSX does not offer "${REQUIRED_CAPABILITY}" yet, closing the connection`,
      );
      this.handlers.onStatus('unsupported');
      connection.disconnect();

      return {
        supported: false,
        closed: within(closed, CLOSE_TIMEOUT_MS).then(() => undefined),
      };
    }

    this.logger?.debug('subscribing to the GSX feed');
    connection.send(subscribeRequest());

    const answered = await within(
      subscribed.then(() => true),
      this.options.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS,
    );

    if (answered === null) {
      this.logger?.debug(
        `GSX did not confirm the subscription within ${seconds(this.options.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS)}, reading the feed anyway`,
      );
    }

    this.handlers.onStatus('connected');

    return { supported: true, closed };
  }

  private logFrame(frame: GsxFrame, decoded: DecodedFrame): void {
    if (this.logger === null) {
      return;
    }

    switch (decoded.kind) {
      case 'hello':
        this.logger.debug(
          `GSX hello: offers ${decoded.capabilities.join(', ') || 'nothing'}, GSX ${decoded.gsxRunning ? 'running' : 'not running'}`,
        );

        return;
      case 'result':
        this.logger.debug(
          `GSX answered ${decoded.id ?? 'a request'}: ${decoded.ok ? 'ok' : 'refused'} ${clipped(frame.raw)}`,
        );

        return;
      case 'snapshot':
        this.logger.debug(
          `GSX snapshot: ${clipped(JSON.stringify(withoutDiscarded(frame.value)))}`,
        );

        return;
      case 'patch':
        if (DISCARDED_KEYS.includes(decoded.key)) {
          return;
        }

        this.logger.debug(`GSX patch ${decoded.key}: ${clipped(frame.raw)}`);

        return;
      case 'event':
        this.logger.debug(`GSX event ${decoded.topic ?? '?'}`);

        return;
      default:
        this.logger.debug(
          `GSX sent an unreadable frame: ${clipped(frame.raw)}`,
        );
    }
  }

  private publish(): void {
    this.handlers.onServices(readServices(this.state.get('services')));
    this.handlers.onStand({
      airport: icaoOf(this.state.get('airport')),
      parking: textOf(this.state.get('parking')),
    });
    this.handlers.onParking?.({
      airport: icaoOf(this.state.get('airport')),
      parking: textOf(this.state.get('parking')),
      parked: this.state.get('state') === GSX_PARKED_STATE,
      gateProperties: textsOf(this.state.get('gateProperties')),
    });
  }

  private forget(status: GsxStatus = 'searching'): void {
    this.state.clear();
    this.handlers.onStatus(status);
    this.handlers.onServices([]);
    this.handlers.onStand({ airport: null, parking: null });
    this.handlers.onParking?.({
      airport: null,
      parking: null,
      parked: false,
      gateProperties: [],
    });
  }
}

function icaoOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  return textOf((value as { icao?: unknown }).icao);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function textsOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry: unknown) => {
    const text = textOf(entry);

    return text === null ? [] : [text];
  });
}

function withoutDiscarded(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !DISCARDED_KEYS.includes(key)),
  );
}

function clipped(raw: string): string {
  return raw.length > MAX_LOGGED_FRAME
    ? `${raw.slice(0, MAX_LOGGED_FRAME)}… (${raw.length} characters)`
    : raw;
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10}s`;
}

function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);

    void promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
