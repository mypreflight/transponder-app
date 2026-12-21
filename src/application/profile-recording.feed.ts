import type {
  ProfileChunk,
  ProfileRecorder,
  ProfileSample,
  SimConditions,
} from '../domain/profile-recording';
import type { Logger } from './ports/logger';
import type {
  ProfileChunkReport,
  ProfileRecordingReporter,
} from './ports/profile-recording';
import { isRefusal, RequestFailedError } from './ports/request';
import { describeError } from './supervisor';

export const QUEUE_CAPACITY = 40;
export const INITIAL_RETRY_DELAY_MS = 1_000;
export const MAX_RETRY_DELAY_MS = 30_000;
export const MAX_SIMULATOR_NAME = 64;

function isSessionRefused(error: unknown): boolean {
  return error instanceof RequestFailedError && error.status === 401;
}

type Queued = {
  flightId: string;
  report: ProfileChunkReport;
};

export class ProfileRecordingFeed {
  private flightId: string | null = null;
  private transmitting = false;
  private simulator: string | null = null;
  private readonly queue: Queued[] = [];
  private sending: Promise<void> | null = null;
  private retryDelayMs = INITIAL_RETRY_DELAY_MS;
  private retryNotBefore = 0;
  private dropped = 0;
  private lastFailure: string | null = null;

  constructor(
    private readonly reporter: ProfileRecordingReporter,
    private readonly recorder: ProfileRecorder,
    private readonly transponderVersion: string,
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
  ) {}

  setFlight(flightId: string | null): void {
    if (flightId === this.flightId) {
      return;
    }

    this.close();
    this.flightId = flightId;
  }

  setTransmitting(transmitting: boolean): void {
    if (transmitting === this.transmitting) {
      return;
    }

    this.close();
    this.transmitting = transmitting;
  }

  setSimulator(simulator: string | null): void {
    if (simulator === null) {
      this.close();
      this.recorder.forgetSimulator();
    }

    this.simulator =
      simulator === null
        ? null
        : simulator.trim().slice(0, MAX_SIMULATOR_NAME) || 'unknown';
  }

  accept(sample: ProfileSample): void {
    if (!this.isRecording()) {
      return;
    }

    this.enqueue(this.recorder.accept(sample));
  }

  noteConditions(conditions: SimConditions): void {
    this.recorder.noteConditions(conditions);
  }

  get droppedCount(): number {
    return this.dropped;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  drain(): Promise<void> {
    if (this.sending !== null || this.now() < this.retryNotBefore) {
      return this.sending ?? Promise.resolve();
    }

    this.sending = this.sendQueued().finally(() => {
      this.sending = null;
    });

    return this.sending;
  }

  private isRecording(): boolean {
    return (
      this.transmitting && this.flightId !== null && this.simulator !== null
    );
  }

  private close(): void {
    if (this.isRecording()) {
      this.enqueue(this.recorder.flush());
    } else {
      this.recorder.flush();
    }
  }

  private enqueue(chunks: ProfileChunk[]): void {
    const flightId = this.flightId;
    const simulator = this.simulator;

    if (flightId === null || simulator === null) {
      return;
    }

    for (const chunk of chunks) {
      for (const touchdown of chunk.touchdowns) {
        this.logger.debug(
          `the simulator recorded a touchdown at ${touchdown.verticalSpeed} fpm, pitch ${touchdown.pitch}°, bank ${touchdown.bank}°, heading ${touchdown.heading}°`,
        );
      }

      this.queue.push({
        flightId,
        report: {
          ...chunk,
          transponderVersion: this.transponderVersion,
          simulator,
        },
      });
    }

    while (this.queue.length > QUEUE_CAPACITY) {
      this.queue.shift();
      this.dropped += 1;
    }
  }

  private async sendQueued(): Promise<void> {
    while (this.queue.length > 0) {
      const next = this.queue[0];

      if (next === undefined) {
        return;
      }

      try {
        await this.reporter.reportProfileChunk(next.flightId, next.report);
        this.forget(next);
        this.logger.debug(
          `sent ${next.report.samples.offsetMs.length} profile samples from ${next.report.startedAt}`,
        );
        this.retryDelayMs = INITIAL_RETRY_DELAY_MS;
        this.retryNotBefore = 0;
        this.noteRecovered();
      } catch (error) {
        if (isRefusal(error) && !isSessionRefused(error)) {
          if (this.forget(next)) {
            this.dropped += 1;
          }

          this.noteFailure(
            `MyPreflight refused a profile chunk, so it was dropped: ${describeError(error)}`,
          );

          continue;
        }

        this.retryNotBefore = this.now() + this.retryDelayMs;
        this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_DELAY_MS);
        this.noteFailure(
          `could not send a profile chunk, retrying: ${describeError(error)}`,
        );

        return;
      }
    }
  }

  private forget(sent: Queued): boolean {
    if (this.queue[0] !== sent) {
      return false;
    }

    this.queue.shift();

    return true;
  }

  private noteFailure(message: string): void {
    if (message === this.lastFailure) {
      return;
    }

    this.lastFailure = message;
    this.logger.warn(message);
  }

  private noteRecovered(): void {
    if (this.lastFailure !== null) {
      this.lastFailure = null;
      this.logger.debug('profile chunks reach MyPreflight again');
    }
  }
}
