import type { Logger } from './ports/logger';
import type {
  TransponderStatusReport,
  TransponderStatusReporter,
} from './ports/transponder-status';
import type { StatusSnapshot } from './status';
import { describeError } from './supervisor';

export const HEARTBEAT_INTERVAL_MS = 15_000;

type Attempt = {
  flightId: string;
  report: TransponderStatusReport;
  nextAt: number;
};

export class TransponderStatusPublisher {
  private flightId: string | null = null;
  private last: Attempt | null = null;
  private sending: Promise<void> | null = null;
  private failure: string | null = null;

  constructor(
    private readonly reporter: TransponderStatusReporter,
    private readonly readStatus: () => TransponderStatusReport,
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
  ) {}

  setFlight(flightId: string | null): void {
    this.flightId = flightId;
  }

  evaluate(): Promise<void> {
    const flightId = this.flightId;

    if (this.sending !== null) {
      return this.sending;
    }

    if (flightId === null) {
      return Promise.resolve();
    }

    const report = this.readStatus();
    const now = this.now();

    if (
      this.last !== null &&
      this.last.flightId === flightId &&
      sameReport(this.last.report, report) &&
      now < this.last.nextAt
    ) {
      return Promise.resolve();
    }

    this.last = { flightId, report, nextAt: now + HEARTBEAT_INTERVAL_MS };
    this.sending = this.send(flightId, report).finally(() => {
      this.sending = null;
    });

    return this.sending;
  }

  private async send(
    flightId: string,
    report: TransponderStatusReport,
  ): Promise<void> {
    try {
      await this.reporter.reportTransponderStatus(flightId, report);

      if (this.failure !== null) {
        this.failure = null;
        this.logger.debug('the status reaches MyPreflight again');
      }
    } catch (error) {
      const reason = describeError(error);

      if (reason !== this.failure) {
        this.failure = reason;
        this.logger.debug(`could not share the status: ${reason}`);
      }
    }
  }
}

export function transponderStatusOf(
  snapshot: StatusSnapshot,
  gsxEnabled: boolean,
  localFeedPort: number | null = null,
): TransponderStatusReport {
  return {
    simulator:
      snapshot.connections.simulator === 'connected'
        ? 'connected'
        : 'disconnected',
    gsx: gsxEnabled ? snapshot.groundHandling : 'off',
    ...(localFeedPort === null ? {} : { localFeedPort }),
  };
}

function sameReport(
  left: TransponderStatusReport,
  right: TransponderStatusReport,
): boolean {
  return (
    left.simulator === right.simulator &&
    left.gsx === right.gsx &&
    left.localFeedPort === right.localFeedPort
  );
}
