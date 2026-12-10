import type { GroundService, ServiceState } from '../domain/ground-services';
import type { GsxSettings } from '../domain/gsx-automation';
import {
  isReportedState,
  isTurnaroundService,
  operatorOf,
  type TurnaroundServiceId,
  type TurnaroundServiceReport,
} from '../domain/turnaround-services';
import type { Logger } from './ports/logger';
import { isRefusal } from './ports/request';
import type { TurnaroundServiceReporter } from './ports/turnaround-services';
import { describeError } from './supervisor';

export const RETRY_AFTER_MS = 30_000;

export type Schedule = (delayMs: number, run: () => void) => () => void;

const scheduleTimeout: Schedule = (delayMs, run) => {
  const timer = setTimeout(run, delayMs);
  timer.unref?.();

  return () => clearTimeout(timer);
};

export class TurnaroundServicePublisher {
  private flightId: string | null = null;
  private enabled = false;
  private generation = 0;
  private seen = new Map<TurnaroundServiceId, ServiceState>();
  private queue: TurnaroundServiceReport[] = [];
  private draining: Promise<void> | null = null;
  private cancelRetry: (() => void) | null = null;
  private warned: string | null = null;

  constructor(
    private readonly reporter: TurnaroundServiceReporter,
    private readonly readServices: () => GroundService[],
    private readonly logger: Logger,
    private readonly schedule: Schedule = scheduleTimeout,
  ) {}

  setFlight(flightId: string | null): void {
    if (flightId === this.flightId) {
      return;
    }

    this.flightId = flightId;
    this.forget();
  }

  setSettings(settings: GsxSettings): void {
    if (settings.integrationEnabled === this.enabled) {
      return;
    }

    this.enabled = settings.integrationEnabled;
    this.forget();
  }

  evaluate(): Promise<void> {
    if (this.flightId === null || !this.enabled) {
      return this.idle();
    }

    for (const service of this.readServices()) {
      this.consider(service);
    }

    return this.drain();
  }

  idle(): Promise<void> {
    return this.draining ?? Promise.resolve();
  }

  private consider(service: GroundService): void {
    if (!isTurnaroundService(service.id) || service.state === null) {
      return;
    }

    const before = this.seen.get(service.id);
    this.seen.set(service.id, service.state);

    if (
      before === undefined ||
      before === service.state ||
      !isReportedState(service.state)
    ) {
      return;
    }

    this.queue.push({
      service: service.id,
      state: service.state,
      operator: operatorOf(service),
    });
  }

  private forget(): void {
    this.generation += 1;
    this.seen = new Map();
    this.queue = [];
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private drain(): Promise<void> {
    if (
      this.draining === null &&
      this.cancelRetry === null &&
      this.queue.length > 0
    ) {
      this.draining = this.send().finally(() => {
        this.draining = null;

        if (this.cancelRetry === null && this.queue.length > 0) {
          void this.drain();
        }
      });
    }

    return this.idle();
  }

  private async send(): Promise<void> {
    const generation = this.generation;

    for (;;) {
      const report = this.queue[0];
      const flightId = this.flightId;

      if (
        report === undefined ||
        flightId === null ||
        generation !== this.generation
      ) {
        return;
      }

      try {
        await this.reporter.reportTurnaroundService(flightId, report);
      } catch (error) {
        if (generation !== this.generation) {
          return;
        }

        if (!isRefusal(error)) {
          this.failed(report, error);

          return;
        }

        this.queue.shift();
        this.logger.debug(
          `MyPreflight did not take ${describe(report)}: ${describeError(error)}`,
        );

        continue;
      }

      if (generation !== this.generation) {
        return;
      }

      this.queue.shift();
      this.shared(report);
    }
  }

  private shared(report: TurnaroundServiceReport): void {
    if (this.warned !== null) {
      this.warned = null;
      this.logger.info('turnaround services reach MyPreflight again');
    }

    this.logger.debug(`${describe(report)} shared with MyPreflight`);
  }

  private failed(report: TurnaroundServiceReport, error: unknown): void {
    this.cancelRetry = this.schedule(RETRY_AFTER_MS, () => {
      this.cancelRetry = null;
      void this.drain();
    });

    const reason = describeError(error);

    if (this.warned === reason) {
      return;
    }

    this.warned = reason;
    this.logger.warn(
      `could not share ${describe(report)}, trying again in ${RETRY_AFTER_MS / 1_000}s: ${reason}`,
    );
  }
}

function describe(report: TurnaroundServiceReport): string {
  return `${report.service} ${report.state}`;
}
