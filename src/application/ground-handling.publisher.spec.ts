import type { GroundHandlingReport } from '../domain/ground-handling';
import type { GroundService, ServiceState } from '../domain/ground-services';
import type { GsxSettings } from '../domain/gsx-automation';
import boarding from '../infrastructure/gsx/fixtures/services-boarding.json';
import { readServices } from '../infrastructure/gsx/services.reader';
import {
  GroundHandlingPublisher,
  PROGRESS_INTERVAL_MS,
  RETRY_AFTER_MS,
} from './ground-handling.publisher';

const FLIGHT_ID = 'b3899775-278e-4496-add1-21385a13d93e';
const OTHER_FLIGHT_ID = '5aada8ba-60c1-4e93-bcee-b59a7c555fdd';

const ON: GsxSettings = {
  integrationEnabled: true,
  autoBoardingEnabled: false,
  autoDeboardingEnabled: false,
};

const OFF: GsxSettings = { ...ON, integrationEnabled: false };

const captured = readServices(boarding.value);

function boardingRow(overrides: Partial<GroundService> = {}): GroundService {
  const row = captured.find((service) => service.id === 'boarding');

  if (row === undefined) {
    throw new Error('the fixture has no boarding row');
  }

  return { ...row, ...overrides };
}

function deboardingRow(state: ServiceState): GroundService {
  return {
    id: 'deboarding',
    state,
    phase: null,
    operator: null,
    passengers: null,
    bagsPercent: null,
    cargo: [],
    fuel: null,
  };
}

type Sent = { flightId: string; report: GroundHandlingReport };

type Timer = { at: number; run: () => void; cancelled: boolean };

function setup() {
  const sent: Sent[] = [];
  const infos: string[] = [];
  const warnings: string[] = [];
  const timers: Timer[] = [];
  const clock = { now: 1_000 };
  const gsx = { services: [] as GroundService[] };
  const reporter = {
    failWith: null as Error | null,
    hold: null as Promise<void> | null,
    async reportGroundHandling(
      flightId: string,
      report: GroundHandlingReport,
    ): Promise<void> {
      sent.push({ flightId, report });

      if (this.hold !== null) {
        await this.hold;
      }

      if (this.failWith !== null) {
        throw this.failWith;
      }
    },
  };
  const logger = {
    debug: () => undefined,
    info: (line: string) => infos.push(line),
    warn: (line: string) => warnings.push(line),
    error: () => undefined,
    child: () => logger,
  };
  const publisher = new GroundHandlingPublisher(
    reporter,
    () => gsx.services,
    logger,
    () => clock.now,
    (delayMs, run) => {
      const timer: Timer = { at: clock.now + delayMs, run, cancelled: false };
      timers.push(timer);

      return () => {
        timer.cancelled = true;
      };
    },
  );

  const advance = async (ms: number): Promise<void> => {
    clock.now += ms;

    for (const timer of timers.filter(
      (each) => !each.cancelled && each.at <= clock.now,
    )) {
      timer.cancelled = true;
      timer.run();
    }

    await publisher.idle();
  };

  return {
    publisher,
    reporter,
    sent,
    infos,
    warnings,
    timers,
    clock,
    gsx,
    advance,
  };
}

function flying() {
  const context = setup();
  context.publisher.setFlight(FLIGHT_ID);
  context.publisher.setSettings(ON);

  return context;
}

describe('GroundHandlingPublisher', () => {
  it('shares the boarding GSX is performing, with every count GSX published', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = captured;

    await publisher.evaluate();

    expect(sent).toEqual([
      {
        flightId: FLIGHT_ID,
        report: {
          service: 'boarding',
          state: 'performing',
          passengers: { done: 1, total: 1 },
          bagsPercent: 100,
          holds: [
            {
              hold: 'front',
              unit: 'ULDs',
              done: 16,
              total: 20,
              trip: 5,
              trips: 5,
            },
            {
              hold: 'rear',
              unit: 'ULDs',
              done: 16,
              total: 16,
              trip: 4,
              trips: 4,
            },
          ],
        },
      },
    ]);
  });

  it('shares nothing while the GSX integration is off', async () => {
    const { publisher, sent, gsx } = setup();
    publisher.setFlight(FLIGHT_ID);
    publisher.setSettings(OFF);
    gsx.services = captured;

    await publisher.evaluate();

    expect(sent).toHaveLength(0);
  });

  it('shares nothing without a current flight', async () => {
    const { publisher, sent, gsx } = setup();
    publisher.setSettings(ON);
    gsx.services = captured;

    await publisher.evaluate();

    expect(sent).toHaveLength(0);
  });

  it('never shares a service GSX only offers, or any other service', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = captured.filter((service) => service.id !== 'boarding');

    await publisher.evaluate();

    expect(sent).toHaveLength(0);
  });

  it('holds new counts back until the interval has passed', async () => {
    const { publisher, sent, gsx, advance } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    gsx.services = [boardingRow({ passengers: { done: 2, total: 1 } })];
    await advance(1_000);
    await publisher.evaluate();

    expect(sent).toHaveLength(1);

    await advance(PROGRESS_INTERVAL_MS);

    expect(sent).toHaveLength(2);
    expect(sent[1]?.report.passengers).toEqual({ done: 2, total: 1 });
  });

  it('sends nothing again while the counts stay the same', async () => {
    const { publisher, sent, gsx, advance } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    await advance(PROGRESS_INTERVAL_MS * 3);
    await publisher.evaluate();

    expect(sent).toHaveLength(1);
  });

  it('sends a change of state straight away', async () => {
    const { publisher, sent, gsx, advance } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    gsx.services = [boardingRow({ state: 'completed' })];
    await advance(1_000);
    await publisher.evaluate();

    expect(sent.map((each) => each.report.state)).toEqual([
      'performing',
      'completed',
    ]);
  });

  it('leaves the last counts of a completed boarding to MyPreflight, once GSX empties the row', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    gsx.services = [
      boardingRow({
        state: 'completed',
        passengers: null,
        bagsPercent: null,
        cargo: [],
      }),
    ];
    await publisher.evaluate();

    expect(sent[1]?.report).toEqual({
      service: 'boarding',
      state: 'completed',
      passengers: null,
      bagsPercent: null,
      holds: [],
    });
  });

  it('leaves a completed boarding completed when GSX bypasses everything at pushback', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = [boardingRow({ state: 'completed' })];
    await publisher.evaluate();

    gsx.services = [
      boardingRow({ state: 'bypassed' }),
      deboardingRow('bypassed'),
    ];
    await publisher.evaluate();

    expect(sent.map((each) => each.report.state)).toEqual(['completed']);
  });

  it('starts from nothing when GSX runs a service again', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = [boardingRow({ state: 'completed' })];
    await publisher.evaluate();

    gsx.services = [
      boardingRow({
        state: 'requested',
        passengers: null,
        bagsPercent: null,
        cargo: [],
      }),
    ];
    await publisher.evaluate();

    expect(sent[1]?.report).toEqual({
      service: 'boarding',
      state: 'requested',
      passengers: null,
      bagsPercent: null,
      holds: [],
    });
  });

  it('sends one report at a time, and only the newest of those waiting', async () => {
    const { publisher, reporter, sent, gsx } = flying();
    let release = (): void => undefined;
    reporter.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    gsx.services = [boardingRow({ state: 'requested' })];
    void publisher.evaluate();
    gsx.services = [boardingRow({ state: 'performing' })];
    void publisher.evaluate();
    gsx.services = [boardingRow({ state: 'completed' })];
    void publisher.evaluate();

    expect(sent.map((each) => each.report.state)).toEqual(['requested']);

    reporter.hold = null;
    release();
    await publisher.idle();

    expect(sent.map((each) => each.report.state)).toEqual([
      'requested',
      'completed',
    ]);
  });

  it('warns once per reason, tries again later, and says when it works again', async () => {
    const { publisher, reporter, sent, gsx, warnings, infos, advance } =
      flying();
    reporter.failWith = new Error('request failed with 422');
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    await advance(PROGRESS_INTERVAL_MS);
    await publisher.evaluate();

    expect(sent).toHaveLength(1);

    await advance(RETRY_AFTER_MS);

    expect(sent).toHaveLength(2);
    expect(warnings).toEqual([
      'could not share boarding progress: request failed with 422',
    ]);

    reporter.failWith = null;
    await advance(RETRY_AFTER_MS);

    expect(sent).toHaveLength(3);
    expect(infos).toEqual(['boarding progress reaches MyPreflight again']);
  });

  it('starts over for a new flight', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    publisher.setFlight(OTHER_FLIGHT_ID);
    await publisher.evaluate();

    expect(sent.map((each) => each.flightId)).toEqual([
      FLIGHT_ID,
      OTHER_FLIGHT_ID,
    ]);
  });

  it('shares the turnaround again when the integration is turned back on', async () => {
    const { publisher, sent, gsx } = flying();
    gsx.services = [boardingRow()];
    await publisher.evaluate();

    publisher.setSettings(OFF);
    await publisher.evaluate();
    publisher.setSettings(ON);
    await publisher.evaluate();

    expect(sent).toHaveLength(2);
  });
});
