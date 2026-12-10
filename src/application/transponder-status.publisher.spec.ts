import type { TransponderStatusReport } from './ports/transponder-status';
import { StatusRegistry } from './status';
import {
  HEARTBEAT_INTERVAL_MS,
  TransponderStatusPublisher,
  transponderStatusOf,
} from './transponder-status.publisher';

const FLIGHT_ID = 'b3899775-278e-4496-add1-21385a13d93e';
const OTHER_FLIGHT_ID = '5aada8ba-60c1-4e93-bcee-b59a7c555fdd';

type Sent = { flightId: string; report: TransponderStatusReport };

function setup() {
  const sent: Sent[] = [];
  const debugs: string[] = [];
  const warnings: string[] = [];
  const clock = { now: 1_000 };
  const links: { current: TransponderStatusReport } = {
    current: { simulator: 'connected', gsx: 'searching' },
  };
  const reporter = {
    failWith: null as Error | null,
    hold: null as Promise<void> | null,
    async reportTransponderStatus(
      flightId: string,
      report: TransponderStatusReport,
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
    debug: (line: string) => debugs.push(line),
    info: () => undefined,
    warn: (line: string) => warnings.push(line),
    error: (line: string) => warnings.push(line),
    child: () => logger,
  };
  const publisher = new TransponderStatusPublisher(
    reporter,
    () => links.current,
    logger,
    () => clock.now,
  );

  return { publisher, reporter, sent, debugs, warnings, clock, links };
}

describe('TransponderStatusPublisher', () => {
  it('stays quiet without a current flight', async () => {
    const { publisher, sent } = setup();

    await publisher.evaluate();

    expect(sent).toEqual([]);
  });

  it('reports the status as soon as there is a flight', async () => {
    const { publisher, sent } = setup();

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();

    expect(sent).toEqual([
      {
        flightId: FLIGHT_ID,
        report: { simulator: 'connected', gsx: 'searching' },
      },
    ]);
  });

  it('holds an unchanged status until the heartbeat is due', async () => {
    const { publisher, sent, clock } = setup();

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();
    clock.now += HEARTBEAT_INTERVAL_MS - 1;
    await publisher.evaluate();

    expect(sent).toHaveLength(1);

    clock.now += 1;
    await publisher.evaluate();

    expect(sent).toHaveLength(2);
  });

  it('reports a change straight away', async () => {
    const { publisher, sent, clock, links } = setup();

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();
    clock.now += 1_000;
    links.current = { simulator: 'disconnected', gsx: 'searching' };
    await publisher.evaluate();

    expect(sent.map((each) => each.report)).toEqual([
      { simulator: 'connected', gsx: 'searching' },
      { simulator: 'disconnected', gsx: 'searching' },
    ]);
  });

  it('reports for a new flight straight away', async () => {
    const { publisher, sent } = setup();

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();
    publisher.setFlight(OTHER_FLIGHT_ID);
    await publisher.evaluate();

    expect(sent.map((each) => each.flightId)).toEqual([
      FLIGHT_ID,
      OTHER_FLIGHT_ID,
    ]);
  });

  it('reports straight away once the live feed for the browser opens', async () => {
    const { publisher, sent, links, clock } = setup();
    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();

    links.current = { ...links.current, localFeedPort: 47744 };
    clock.now += 1_000;
    await publisher.evaluate();

    expect(sent.map(({ report }) => report)).toEqual([
      { simulator: 'connected', gsx: 'searching' },
      { simulator: 'connected', gsx: 'searching', localFeedPort: 47744 },
    ]);
  });

  it('stops reporting once the flight is gone', async () => {
    const { publisher, sent, clock } = setup();

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();
    publisher.setFlight(null);
    clock.now += HEARTBEAT_INTERVAL_MS;
    await publisher.evaluate();

    expect(sent).toHaveLength(1);
  });

  it('sends one report at a time', async () => {
    const { publisher, reporter, sent, links } = setup();
    let release: () => void = () => undefined;
    reporter.hold = new Promise((resolve) => {
      release = resolve;
    });

    publisher.setFlight(FLIGHT_ID);
    const first = publisher.evaluate();
    links.current = { simulator: 'disconnected', gsx: 'searching' };
    const second = publisher.evaluate();

    expect(sent).toHaveLength(1);

    release();
    await Promise.all([first, second]);
    reporter.hold = null;
    await publisher.evaluate();

    expect(sent.map((each) => each.report.simulator)).toEqual([
      'connected',
      'disconnected',
    ]);
  });

  it('waits for the next heartbeat after a refusal, logging it once and only for debugging', async () => {
    const { publisher, reporter, sent, debugs, warnings, clock } = setup();
    reporter.failWith = new Error('request failed with 404');

    publisher.setFlight(FLIGHT_ID);
    await publisher.evaluate();
    clock.now += 1_000;
    await publisher.evaluate();

    expect(sent).toHaveLength(1);

    clock.now += HEARTBEAT_INTERVAL_MS;
    await publisher.evaluate();

    expect(sent).toHaveLength(2);
    expect(debugs).toEqual([
      'could not share the status: request failed with 404',
    ]);
    expect(warnings).toEqual([]);

    reporter.failWith = null;
    clock.now += HEARTBEAT_INTERVAL_MS;
    await publisher.evaluate();

    expect(debugs.at(-1)).toBe('the status reaches MyPreflight again');
  });
});

describe('transponderStatusOf', () => {
  it('reads the simulator and GSX off the dashboard', () => {
    const status = new StatusRegistry();
    status.set('simulator', 'connected');
    status.setGroundHandling('connected', [], { airport: null, parking: null });

    expect(transponderStatusOf(status.snapshot(), true)).toEqual({
      simulator: 'connected',
      gsx: 'connected',
    });
  });

  it('reads anything short of connected as a disconnected simulator', () => {
    const status = new StatusRegistry();
    status.set('simulator', 'standby');

    expect(transponderStatusOf(status.snapshot(), true).simulator).toBe(
      'disconnected',
    );
  });

  it('reads GSX as off when the Transponder is set not to look for it', () => {
    const status = new StatusRegistry();

    expect(transponderStatusOf(status.snapshot(), false).gsx).toBe('off');
  });

  it('names the port of the live feed for the browser while it is open', () => {
    const status = new StatusRegistry();

    expect(transponderStatusOf(status.snapshot(), true, 47744)).toEqual({
      simulator: 'disconnected',
      gsx: 'searching',
      localFeedPort: 47744,
    });
  });

  it('names no port while the live feed for the browser is closed, as an older API takes none', () => {
    const status = new StatusRegistry();

    expect(
      transponderStatusOf(status.snapshot(), true, null),
    ).not.toHaveProperty('localFeedPort');
  });
});
