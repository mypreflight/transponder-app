import type { GsxSettings } from '../domain/gsx-automation';
import type { ParkedStandReport } from '../domain/parked-stand';
import type { SimSample } from '../domain/sim-sample';
import {
  ParkedStandPublisher,
  RETRY_AFTER_MS,
  STAND_SETTLE_MS,
} from './parked-stand.publisher';
import { NO_PARKING, type Parking } from './ports/ground-services';
import { RequestFailedError } from './ports/request';

const FLIGHT_ID = 'b3899775-278e-4496-add1-21385a13d93e';

const ON: GsxSettings = {
  integrationEnabled: true,
  autoBoardingEnabled: false,
  autoDeboardingEnabled: false,
};

const OFF: GsxSettings = { ...ON, integrationEnabled: false };

const E7: Parking = {
  airport: 'EHAM',
  parking: 'E-Pier => Heavy | Gate E7',
  parked: true,
  gateProperties: ['jetway', 'underground fuel', 'max wingspan 66m'],
};

const E5_WITH_E7_GATE: Parking = {
  ...E7,
  parking: 'E-Pier => Heavy | Gate E5',
};

const E5: Parking = {
  ...E5_WITH_E7_GATE,
  gateProperties: ['jetway', 'underground fuel', 'max wingspan 62m'],
};

type Sent = { flightId: string; report: ParkedStandReport };

type Timer = { at: number; run: () => void; cancelled: boolean };

function setup() {
  const sent: Sent[] = [];
  const warnings: string[] = [];
  const infos: string[] = [];
  const timers: Timer[] = [];
  const clock = { now: Date.parse('2026-12-09T21:48:59.481Z') };
  const reporter = {
    failWith: [] as Error[],
    async reportParkedStand(
      flightId: string,
      report: ParkedStandReport,
    ): Promise<void> {
      sent.push({ flightId, report });

      const failure = this.failWith.shift();

      if (failure !== undefined) {
        throw failure;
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
  const publisher = new ParkedStandPublisher(
    reporter,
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

    await publisher.evaluate();
  };

  const park = async (parking: Parking): Promise<void> => {
    publisher.setParking(parking);
    await publisher.evaluate();
  };

  const standStill = (overrides: Partial<SimSample> = {}): void => {
    publisher.setSample({
      sampledAt: new Date(clock.now),
      latitude: 52.3117,
      longitude: 4.7652,
      altitude: -11,
      groundSpeed: 0,
      track: 92,
      verticalRate: 0,
      isOnGround: true,
      transponderCodeBcd: 0x2000,
      aircraftIdentifier: 'ASXGS',
      ...overrides,
    });
  };

  return {
    publisher,
    reporter,
    sent,
    warnings,
    infos,
    clock,
    advance,
    park,
    standStill,
  };
}

function checkedIn() {
  const context = setup();
  context.publisher.setFlight({ id: FLIGHT_ID, status: 'checked_in' });
  context.publisher.setSettings(ON);

  return context;
}

describe('ParkedStandPublisher', () => {
  it('shares the stand once GSX has named it for a moment, with where the aircraft stands', async () => {
    const { sent, park, advance, standStill } = checkedIn();

    await park(E7);
    await advance(500);
    standStill();
    await advance(STAND_SETTLE_MS);

    expect(sent).toEqual([
      {
        flightId: FLIGHT_ID,
        report: {
          airport: 'EHAM',
          parking: 'E-Pier => Heavy | Gate E7',
          gateProperties: ['jetway', 'underground fuel', 'max wingspan 66m'],
          position: { latitude: 52.3117, longitude: 4.7652 },
        },
      },
    ]);
  });

  it('waits for the properties GSX sends after a new stand, so the stand never takes the last gate’s', async () => {
    const { sent, park, advance } = checkedIn();

    await park(E5_WITH_E7_GATE);
    await advance(35);
    await park(E5);
    await advance(STAND_SETTLE_MS);

    expect(sent.map(({ report }) => report.gateProperties)).toEqual([
      ['jetway', 'underground fuel', 'max wingspan 62m'],
    ]);
  });

  it('shares no position taken before GSX named the stand, or while the aircraft moves', async () => {
    const { sent, park, advance, standStill } = checkedIn();

    standStill();
    await advance(1);
    await park(E7);
    await advance(STAND_SETTLE_MS);

    const { sent: movingSent, ...moving } = checkedIn();
    await moving.park(E7);
    moving.standStill({ groundSpeed: 4 });
    await moving.advance(STAND_SETTLE_MS);

    expect(sent[0]?.report.position).toBeNull();
    expect(movingSent[0]?.report.position).toBeNull();
  });

  it('shares nothing while GSX does not have the aircraft parked', async () => {
    const { sent, park, advance } = checkedIn();

    await park({ ...E7, parked: false });
    await advance(STAND_SETTLE_MS);

    expect(sent).toEqual([]);
  });

  it('shares nothing for a stand MyPreflight could not look up', async () => {
    const { sent, park, advance } = checkedIn();

    await park({ ...E7, airport: null });
    await advance(STAND_SETTLE_MS);

    expect(sent).toEqual([]);
  });

  it('shares nothing without a flight, or with the GSX integration off', async () => {
    const withoutFlight = setup();
    withoutFlight.publisher.setSettings(ON);
    await withoutFlight.park(E7);
    await withoutFlight.advance(STAND_SETTLE_MS);

    const switchedOff = checkedIn();
    switchedOff.publisher.setSettings(OFF);
    await switchedOff.park(E7);
    await switchedOff.advance(STAND_SETTLE_MS);

    expect(withoutFlight.sent).toEqual([]);
    expect(switchedOff.sent).toEqual([]);
  });

  it('shares the same stand only once while the flight stays where it is', async () => {
    const { sent, park, advance } = checkedIn();

    await park(E7);
    await advance(STAND_SETTLE_MS);
    await park(NO_PARKING);
    await park(E7);
    await advance(STAND_SETTLE_MS);

    expect(sent).toHaveLength(1);
  });

  it('shares the stand again once the flight moves on, as MyPreflight takes it only at some stages', async () => {
    const { publisher, sent, park, advance } = checkedIn();

    await park(E7);
    await advance(STAND_SETTLE_MS);
    publisher.setFlight({ id: FLIGHT_ID, status: 'boarding_started' });
    await publisher.evaluate();

    expect(sent).toHaveLength(2);
  });

  it('does not ask again for a stand MyPreflight refused', async () => {
    const { reporter, sent, warnings, park, advance } = checkedIn();
    reporter.failWith = [
      new RequestFailedError(`/api/v1/flight/${FLIGHT_ID}/parked-stand`, 422),
    ];

    await park(E7);
    await advance(STAND_SETTLE_MS);
    await advance(RETRY_AFTER_MS);

    expect(sent).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('tries again after a failure, warning once', async () => {
    const { reporter, sent, warnings, infos, park, advance } = checkedIn();
    reporter.failWith = [new Error('fetch failed'), new Error('fetch failed')];

    await park(E7);
    await advance(STAND_SETTLE_MS);
    await advance(RETRY_AFTER_MS);
    await advance(RETRY_AFTER_MS);

    expect(sent).toHaveLength(3);
    expect(warnings).toEqual([
      'could not share the stand GSX names, E-Pier => Heavy | Gate E7 at EHAM, trying again in 30s: fetch failed',
    ]);
    expect(infos).toEqual(['the stand GSX names reaches MyPreflight again']);
  });
});
