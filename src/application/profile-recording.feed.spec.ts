import {
  type ProfileSample,
  ProfileRecorder,
} from '../domain/profile-recording';
import type { ProfileChunkReport } from './ports/profile-recording';
import { RequestFailedError } from './ports/request';
import {
  INITIAL_RETRY_DELAY_MS,
  MAX_SIMULATOR_NAME,
  ProfileRecordingFeed,
  QUEUE_CAPACITY,
} from './profile-recording.feed';

const FLIGHT_ID = '2d1c92f6-8ed1-4921-9a70-f71b1ed2e72d';
const OTHER_FLIGHT_ID = '04be266c-df78-4bec-9f50-281cc02ce7f2';
const START = Date.parse('2026-12-21T10:00:00.000Z');

type Sent = { flightId: string; report: ProfileChunkReport };

function onRunway(at: number): ProfileSample {
  return {
    sampledAt: at,
    latitude: 50.0326,
    longitude: 8.53463,
    altitude: 364,
    height: 0,
    groundElevation: 364,
    groundSpeed: 20,
    indicatedAirspeed: 28,
    verticalSpeed: 0,
    pitch: 0,
    bank: 0,
    heading: 69.6,
    gForce: 1,
    gearDown: true,
    flapsHandle: 2,
    onGround: true,
    onRunway: true,
  };
}

function setup() {
  const sent: Sent[] = [];
  const warnings: string[] = [];
  const clock = { now: START };
  const reporter = {
    failures: [] as Error[],
    hold: null as Promise<void> | null,
    async reportProfileChunk(
      flightId: string,
      report: ProfileChunkReport,
    ): Promise<void> {
      if (this.hold !== null) {
        const hold = this.hold;
        this.hold = null;
        await hold;
      }

      const failure = this.failures.shift();

      if (failure !== undefined) {
        throw failure;
      }

      sent.push({ flightId, report });
    },
  };
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (line: string) => warnings.push(line),
    error: (line: string) => warnings.push(line),
    child: () => logger,
  };
  const feed = new ProfileRecordingFeed(
    reporter,
    new ProfileRecorder(),
    '1.14.0',
    logger,
    () => clock.now,
  );

  return { feed, reporter, sent, warnings, clock };
}

function recording(feed: ProfileRecordingFeed): void {
  feed.setSimulator('SunRise 12.1');
  feed.setFlight(FLIGHT_ID);
  feed.setTransmitting(true);
}

describe('ProfileRecordingFeed', () => {
  it('records nothing without a current flight, transmission or a simulator', async () => {
    const { feed, sent } = setup();

    feed.setSimulator('SunRise 12.1');
    feed.setTransmitting(true);
    feed.accept(onRunway(START));
    feed.setFlight(FLIGHT_ID);
    feed.setTransmitting(false);
    feed.accept(onRunway(START + 1_000));
    feed.setTransmitting(true);
    feed.setSimulator(null);
    feed.accept(onRunway(START + 2_000));
    await feed.drain();

    expect(sent).toEqual([]);
  });

  it('sends each finished chunk to the flight, with the version and simulator that recorded it', async () => {
    const { feed, sent } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.accept(onRunway(START + 1_000));
    feed.accept({ ...onRunway(START + 2_000), onRunway: false });
    await feed.drain();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.flightId).toBe(FLIGHT_ID);
    expect(sent[0]?.report).toMatchObject({
      transponderVersion: '1.14.0',
      simulator: 'SunRise 12.1',
      startedAt: '2026-12-21T10:00:00.000Z',
      touchdowns: [],
    });
    expect(sent[0]?.report.samples.offsetMs).toEqual([0, 1_000]);
  });

  it('sends what was recorded for a flight when the current flight changes', async () => {
    const { feed, sent } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.setFlight(OTHER_FLIGHT_ID);
    await feed.drain();

    expect(sent.map((entry) => entry.flightId)).toEqual([FLIGHT_ID]);
  });

  it('sends what was recorded when the transponder goes to standby or the simulator closes', async () => {
    const { feed, sent } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    feed.setTransmitting(true);
    feed.accept(onRunway(START + 5_000));
    feed.setSimulator(null);
    await feed.drain();

    expect(sent).toHaveLength(2);
  });

  it('drops a chunk MyPreflight refuses and goes on with the next', async () => {
    const { feed, reporter, sent, warnings } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    feed.setTransmitting(true);
    feed.accept(onRunway(START + 5_000));
    feed.setTransmitting(false);
    reporter.failures.push(new RequestFailedError('/profile-recording', 422));
    await feed.drain();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.report.startedAt).toBe('2026-12-21T10:00:05.000Z');
    expect(feed.droppedCount).toBe(1);
    expect(warnings).toHaveLength(1);
  });

  it('keeps a chunk while MyPreflight refuses the session, since signing in again fixes that', async () => {
    const { feed, reporter, sent, clock } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    reporter.failures.push(new RequestFailedError('/profile-recording', 401));
    await feed.drain();

    expect(feed.queuedCount).toBe(1);
    expect(feed.droppedCount).toBe(0);

    clock.now += INITIAL_RETRY_DELAY_MS;
    await feed.drain();

    expect(sent).toHaveLength(1);
  });

  it('keeps a chunk it could not send and tries it again later, in order', async () => {
    const { feed, reporter, sent, clock } = setup();

    recording(feed);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    reporter.failures.push(new Error('socket hang up'));
    await feed.drain();

    expect(sent).toEqual([]);
    expect(feed.queuedCount).toBe(1);

    await feed.drain();
    expect(sent).toEqual([]);

    clock.now += INITIAL_RETRY_DELAY_MS;
    await feed.drain();

    expect(sent).toHaveLength(1);
    expect(feed.queuedCount).toBe(0);
  });

  it(`keeps at most ${QUEUE_CAPACITY} chunks waiting, dropping the oldest`, () => {
    const { feed } = setup();

    recording(feed);

    for (let index = 0; index <= QUEUE_CAPACITY; index += 1) {
      feed.accept(onRunway(START + index * 10_000));
      feed.setTransmitting(false);
      feed.setTransmitting(true);
    }

    expect(feed.queuedCount).toBe(QUEUE_CAPACITY);
    expect(feed.droppedCount).toBe(1);
  });

  it('never forgets a chunk it has not sent when the queue overflows during a send', async () => {
    const { feed, reporter, sent } = setup();
    let release = (): void => undefined;
    reporter.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    recording(feed);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    const sending = feed.drain();
    feed.setTransmitting(true);

    for (let index = 1; index <= QUEUE_CAPACITY; index += 1) {
      feed.accept(onRunway(START + index * 10_000));
      feed.setTransmitting(false);
      feed.setTransmitting(true);
    }

    release();
    await sending;

    const startedAt = sent.map((entry) => entry.report.startedAt);

    expect(new Set(startedAt).size).toBe(startedAt.length);
    expect(sent).toHaveLength(QUEUE_CAPACITY + 1);
  });

  it('names the simulator the way the API accepts it', async () => {
    const { feed, sent } = setup();

    recording(feed);
    feed.setSimulator(`  ${'S'.repeat(80)}  `);
    feed.accept(onRunway(START));
    feed.setTransmitting(false);
    await feed.drain();

    expect(sent[0]?.report.simulator).toHaveLength(MAX_SIMULATOR_NAME);
  });
});
