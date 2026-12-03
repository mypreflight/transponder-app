import {
  countsOf,
  type GroundHandlingCounts,
  type GroundHandlingReport,
  type HandledService,
  type HandlingState,
  handlingStateOf,
  isFinished,
  isHandledService,
  NO_COUNTS,
  rememberCounts,
  sameCounts,
  settleHandlingState,
} from '../domain/ground-handling';
import type { GroundService } from '../domain/ground-services';
import type { GsxSettings } from '../domain/gsx-automation';
import type { GroundHandlingReporter } from './ports/ground-handling';
import type { Logger } from './ports/logger';
import { describeError } from './supervisor';

export const PROGRESS_INTERVAL_MS = 5_000;

export const RETRY_AFTER_MS = 30_000;

export type Schedule = (delayMs: number, run: () => void) => () => void;

const scheduleTimeout: Schedule = (delayMs, run) => {
  const timer = setTimeout(run, delayMs);
  timer.unref?.();

  return () => clearTimeout(timer);
};

type Track = {
  state: HandlingState | null;
  counts: GroundHandlingCounts;
  sentState: HandlingState | null;
  sentCounts: GroundHandlingCounts | null;
  nextAt: number;
};

type Wake = {
  at: number;
  cancel: () => void;
};

export class GroundHandlingPublisher {
  private flightId: string | null = null;
  private enabled = false;
  private generation = 0;
  private tracks = new Map<HandledService, Track>();
  private pending = new Map<HandledService, GroundHandlingReport>();
  private warned = new Map<HandledService, string>();
  private draining: Promise<void> | null = null;
  private wake: Wake | null = null;

  constructor(
    private readonly reporter: GroundHandlingReporter,
    private readonly readServices: () => GroundService[],
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
    private readonly schedule: Schedule = scheduleTimeout,
  ) {}

  setFlight(flightId: string | null): void {
    if (flightId === this.flightId) {
      return;
    }

    this.flightId = flightId;
    this.generation += 1;
    this.tracks = new Map();
    this.pending = new Map();
    this.warned = new Map();
    this.cancelWake();
  }

  setSettings(settings: GsxSettings): void {
    if (settings.integrationEnabled === this.enabled) {
      return;
    }

    this.enabled = settings.integrationEnabled;

    if (this.enabled) {
      return;
    }

    this.generation += 1;
    this.pending = new Map();
    this.cancelWake();

    for (const track of this.tracks.values()) {
      track.sentState = null;
      track.sentCounts = null;
      track.nextAt = 0;
    }
  }

  evaluate(): Promise<void> {
    this.cancelWake();

    if (this.flightId === null || !this.enabled) {
      return this.idle();
    }

    const now = this.now();

    for (const service of this.readServices()) {
      if (isHandledService(service.id)) {
        this.consider(service.id, service, now);
      }
    }

    return this.drain();
  }

  idle(): Promise<void> {
    return this.draining ?? Promise.resolve();
  }

  private consider(
    id: HandledService,
    service: GroundService,
    now: number,
  ): void {
    const seen = handlingStateOf(service.state);

    if (seen === null) {
      return;
    }

    const track = this.trackOf(id);
    const state = settleHandlingState(track.state, seen);

    if (state === null) {
      return;
    }

    if (track.state !== null && isFinished(track.state) && !isFinished(state)) {
      track.counts = NO_COUNTS;
    }

    track.state = state;
    track.counts = rememberCounts(track.counts, countsOf(service));

    if (state !== track.sentState) {
      this.queue(id, state, track, now);

      return;
    }

    if (
      track.sentCounts !== null &&
      sameCounts(track.counts, track.sentCounts)
    ) {
      return;
    }

    if (now >= track.nextAt) {
      this.queue(id, state, track, now);
    } else {
      this.wakeAt(track.nextAt);
    }
  }

  private trackOf(id: HandledService): Track {
    const known = this.tracks.get(id);

    if (known !== undefined) {
      return known;
    }

    const track: Track = {
      state: null,
      counts: NO_COUNTS,
      sentState: null,
      sentCounts: null,
      nextAt: 0,
    };
    this.tracks.set(id, track);

    return track;
  }

  private queue(
    id: HandledService,
    state: HandlingState,
    track: Track,
    now: number,
  ): void {
    track.sentState = state;
    track.sentCounts = track.counts;
    track.nextAt = now + PROGRESS_INTERVAL_MS;

    this.pending.set(id, {
      service: id,
      state,
      passengers: track.counts.passengers,
      bagsPercent: track.counts.bagsPercent,
      holds: track.counts.holds,
    });
  }

  private drain(): Promise<void> {
    if (this.draining === null && this.pending.size > 0) {
      this.draining = this.send().finally(() => {
        this.draining = null;

        if (this.pending.size > 0) {
          void this.drain();
        }
      });
    }

    return this.idle();
  }

  private async send(): Promise<void> {
    for (;;) {
      const next = this.pending.values().next();
      const flightId = this.flightId;

      if (next.done === true || flightId === null) {
        return;
      }

      const report = next.value;
      const generation = this.generation;
      this.pending.delete(report.service);

      try {
        await this.reporter.reportGroundHandling(flightId, report);

        if (generation === this.generation) {
          this.shared(report);
        }
      } catch (error) {
        if (generation === this.generation) {
          this.failed(report, error);
        }
      }
    }
  }

  private shared(report: GroundHandlingReport): void {
    if (this.warned.delete(report.service)) {
      this.logger.info(`${report.service} progress reaches MyPreflight again`);
    }

    this.logger.debug(
      `${report.service} ${report.state} shared with MyPreflight`,
    );
  }

  private failed(report: GroundHandlingReport, error: unknown): void {
    const track = this.tracks.get(report.service);

    if (track !== undefined && !this.pending.has(report.service)) {
      track.sentCounts = null;
      track.nextAt = this.now() + RETRY_AFTER_MS;
      this.wakeAt(track.nextAt);
    }

    const reason = describeError(error);

    if (this.warned.get(report.service) === reason) {
      return;
    }

    this.warned.set(report.service, reason);
    this.logger.warn(`could not share ${report.service} progress: ${reason}`);
  }

  private wakeAt(at: number): void {
    if (this.wake !== null && this.wake.at <= at) {
      return;
    }

    this.cancelWake();

    const cancel = this.schedule(Math.max(0, at - this.now()), () => {
      this.wake = null;
      void this.evaluate();
    });

    this.wake = { at, cancel };
  }

  private cancelWake(): void {
    this.wake?.cancel();
    this.wake = null;
  }
}
