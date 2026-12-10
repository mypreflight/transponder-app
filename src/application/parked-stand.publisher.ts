import type { FlightStatus } from '../domain/flight-status';
import type { GsxSettings } from '../domain/gsx-automation';
import {
  type ParkedStandReport,
  parkedStandOf,
  standPositionOf,
} from '../domain/parked-stand';
import type { SimSample } from '../domain/sim-sample';
import { NO_PARKING, type Parking } from './ports/ground-services';
import type { Logger } from './ports/logger';
import type { ParkedStandReporter } from './ports/parked-stand';
import { isRefusal } from './ports/request';
import { describeError } from './supervisor';

export const STAND_SETTLE_MS = 2_000;

export const RETRY_AFTER_MS = 30_000;

export type StandFlight = {
  id: string;
  status: FlightStatus | null;
};

export type Schedule = (delayMs: number, run: () => void) => () => void;

const scheduleTimeout: Schedule = (delayMs, run) => {
  const timer = setTimeout(run, delayMs);
  timer.unref?.();

  return () => clearTimeout(timer);
};

export class ParkedStandPublisher {
  private flight: StandFlight | null = null;
  private enabled = false;
  private parking: Parking = NO_PARKING;
  private changedAt = 0;
  private sample: SimSample | null = null;
  private told: string | null = null;
  private retryAt = 0;
  private sending: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private warned: string | null = null;

  constructor(
    private readonly reporter: ParkedStandReporter,
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
    private readonly schedule: Schedule = scheduleTimeout,
  ) {}

  setFlight(flight: StandFlight | null): void {
    this.flight = flight;
  }

  setSettings(settings: GsxSettings): void {
    this.enabled = settings.integrationEnabled;
  }

  setSample(sample: SimSample): void {
    this.sample = sample;
  }

  setParking(parking: Parking): void {
    if (sameParking(parking, this.parking)) {
      return;
    }

    this.parking = parking;
    this.changedAt = this.now();
  }

  evaluate(): Promise<void> {
    if (this.sending !== null) {
      return this.sending;
    }

    const flight = this.flight;

    if (flight === null || !this.enabled || !this.parking.parked) {
      return Promise.resolve();
    }

    const stand = parkedStandOf(
      this.parking.airport,
      this.parking.parking,
      this.parking.gateProperties,
    );

    if (stand === null) {
      return Promise.resolve();
    }

    const key = JSON.stringify([
      flight.id,
      flight.status,
      stand.airport,
      stand.parking,
      stand.gateProperties,
    ]);

    if (key === this.told) {
      return Promise.resolve();
    }

    const readyAt = Math.max(this.changedAt + STAND_SETTLE_MS, this.retryAt);

    if (this.now() < readyAt) {
      this.wakeAt(readyAt);

      return Promise.resolve();
    }

    const report: ParkedStandReport = {
      ...stand,
      position: standPositionOf(this.sample, this.changedAt),
    };

    this.sending = this.send(flight.id, key, report).finally(() => {
      this.sending = null;
      void this.evaluate();
    });

    return this.sending;
  }

  private async send(
    flightId: string,
    key: string,
    report: ParkedStandReport,
  ): Promise<void> {
    try {
      await this.reporter.reportParkedStand(flightId, report);
    } catch (error) {
      if (isRefusal(error)) {
        this.told = key;
        this.logger.debug(
          `MyPreflight did not take the stand GSX names, ${describe(report)}: ${describeError(error)}`,
        );

        return;
      }

      this.failed(report, error);

      return;
    }

    this.told = key;
    this.retryAt = 0;

    if (this.warned !== null) {
      this.warned = null;
      this.logger.info('the stand GSX names reaches MyPreflight again');
    }

    this.logger.debug(`${describe(report)} shared with MyPreflight`);
  }

  private failed(report: ParkedStandReport, error: unknown): void {
    this.retryAt = this.now() + RETRY_AFTER_MS;

    const reason = describeError(error);

    if (this.warned === reason) {
      return;
    }

    this.warned = reason;
    this.logger.warn(
      `could not share the stand GSX names, ${describe(report)}, trying again in ${RETRY_AFTER_MS / 1_000}s: ${reason}`,
    );
  }

  private wakeAt(at: number): void {
    this.wake?.();
    this.wake = this.schedule(Math.max(0, at - this.now()), () => {
      this.wake = null;
      void this.evaluate();
    });
  }
}

function sameParking(one: Parking, other: Parking): boolean {
  return (
    one.airport === other.airport &&
    one.parking === other.parking &&
    one.parked === other.parked &&
    one.gateProperties.length === other.gateProperties.length &&
    one.gateProperties.every(
      (property, index) => property === other.gateProperties[index],
    )
  );
}

function describe(report: ParkedStandReport): string {
  return `${report.parking} at ${report.airport}`;
}
