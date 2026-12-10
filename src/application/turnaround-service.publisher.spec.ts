import type { GroundService, ServiceState } from '../domain/ground-services';
import type { GsxSettings } from '../domain/gsx-automation';
import type { TurnaroundServiceReport } from '../domain/turnaround-services';
import boarding from '../infrastructure/gsx/fixtures/services-boarding.json';
import { readServices } from '../infrastructure/gsx/services.reader';
import { RequestFailedError } from './ports/request';
import {
  RETRY_AFTER_MS,
  TurnaroundServicePublisher,
} from './turnaround-service.publisher';

const FLIGHT_ID = 'b3899775-278e-4496-add1-21385a13d93e';
const OTHER_FLIGHT_ID = '5aada8ba-60c1-4e93-bcee-b59a7c555fdd';

const ON: GsxSettings = {
  integrationEnabled: true,
  autoBoardingEnabled: false,
  autoDeboardingEnabled: false,
};

const OFF: GsxSettings = { ...ON, integrationEnabled: false };

const captured = readServices(boarding.value);

function withState(
  services: GroundService[],
  id: GroundService['id'],
  state: ServiceState,
  operator: string | null = null,
): GroundService[] {
  return services.map((service) =>
    service.id === id ? { ...service, state, operator } : service,
  );
}

type Sent = { flightId: string; report: TurnaroundServiceReport };

type Timer = { delayMs: number; run: () => void; cancelled: boolean };

function setup() {
  const sent: Sent[] = [];
  const infos: string[] = [];
  const warnings: string[] = [];
  const timers: Timer[] = [];
  const gsx = { services: [] as GroundService[] };
  const reporter = {
    failWith: [] as Error[],
    async reportTurnaroundService(
      flightId: string,
      report: TurnaroundServiceReport,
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
  const publisher = new TurnaroundServicePublisher(
    reporter,
    () => gsx.services,
    logger,
    (delayMs, run) => {
      const timer: Timer = { delayMs, run, cancelled: false };
      timers.push(timer);

      return () => {
        timer.cancelled = true;
      };
    },
  );

  const fire = async (): Promise<void> => {
    for (const timer of timers.filter((each) => !each.cancelled)) {
      timer.cancelled = true;
      timer.run();
    }

    await publisher.idle();
  };

  const see = async (services: GroundService[]): Promise<void> => {
    gsx.services = services;
    await publisher.evaluate();
  };

  return { publisher, reporter, sent, infos, warnings, timers, fire, see };
}

async function watching() {
  const context = setup();
  context.publisher.setFlight(FLIGHT_ID);
  context.publisher.setSettings(ON);
  await context.see(captured);

  return context;
}

describe('TurnaroundServicePublisher', () => {
  it('shares nothing GSX shows when it starts watching, so a service left over from the last flight is not recorded', async () => {
    const { sent } = await watching();

    expect(sent).toEqual([]);
  });

  it('shares each change of a service GSX makes while it watches, with the operator', async () => {
    const { sent, see } = await watching();

    await see(withState(captured, 'refueling', 'requested'));
    await see(withState(captured, 'refueling', 'performing', 'Total Energies'));
    await see(withState(captured, 'refueling', 'completed', 'Total Energies'));

    expect(sent).toEqual([
      {
        flightId: FLIGHT_ID,
        report: { service: 'refueling', state: 'requested', operator: null },
      },
      {
        flightId: FLIGHT_ID,
        report: {
          service: 'refueling',
          state: 'performing',
          operator: 'Total Energies',
        },
      },
      {
        flightId: FLIGHT_ID,
        report: {
          service: 'refueling',
          state: 'completed',
          operator: 'Total Energies',
        },
      },
    ]);
  });

  it('shares a state GSX publishes again only once', async () => {
    const { sent, see } = await watching();

    await see(withState(captured, 'catering', 'performing'));
    await see(withState(captured, 'catering', 'performing'));

    expect(sent.map(({ report }) => report.state)).toEqual(['performing']);
  });

  it('does not share a service becoming requestable again', async () => {
    const { sent, see } = await watching();

    await see(withState(captured, 'jetway', 'requestable'));

    expect(sent).toEqual([]);
  });

  it('leaves boarding and deboarding to the ground handling report', async () => {
    const { sent, see } = await watching();

    await see(withState(captured, 'boarding', 'completed'));
    await see(withState(captured, 'deboarding', 'requested'));

    expect(sent).toEqual([]);
  });

  it('shares nothing without a flight', async () => {
    const { publisher, sent, see } = setup();
    publisher.setSettings(ON);

    await see(captured);
    await see(withState(captured, 'refueling', 'requested'));

    expect(sent).toEqual([]);
  });

  it('shares nothing while the GSX integration is off', async () => {
    const { publisher, sent, see } = await watching();
    publisher.setSettings(OFF);

    await see(withState(captured, 'refueling', 'requested'));

    expect(sent).toEqual([]);
  });

  it('starts watching afresh when the GSX integration is turned on', async () => {
    const { publisher, sent, see } = await watching();
    publisher.setSettings(OFF);
    publisher.setSettings(ON);

    await see(withState(captured, 'refueling', 'completed'));
    await see(withState(captured, 'gpu', 'requested'));

    expect(sent.map(({ report }) => report.service)).toEqual(['gpu']);
  });

  it('starts watching afresh for another flight', async () => {
    const { publisher, sent, see } = await watching();
    publisher.setFlight(OTHER_FLIGHT_ID);

    await see(withState(captured, 'refueling', 'completed'));
    await see(withState(captured, 'water', 'requested'));

    expect(sent).toEqual([
      {
        flightId: OTHER_FLIGHT_ID,
        report: { service: 'water', state: 'requested', operator: null },
      },
    ]);
  });

  it('keeps watching while GSX shows no services, so a change it made meanwhile is still shared', async () => {
    const { sent, see } = await watching();

    await see([]);
    await see(withState(captured, 'refueling', 'completed'));

    expect(sent.map(({ report }) => report.state)).toEqual(['completed']);
  });

  it('tries a change again after a failure, before the changes behind it, and warns once', async () => {
    const { reporter, sent, warnings, timers, infos, fire, see } =
      await watching();
    reporter.failWith = [new Error('fetch failed'), new Error('fetch failed')];

    await see(withState(captured, 'refueling', 'requested'));
    await see(withState(captured, 'refueling', 'performing'));
    await fire();

    expect(timers.map((timer) => timer.delayMs)).toEqual([
      RETRY_AFTER_MS,
      RETRY_AFTER_MS,
    ]);

    await fire();

    expect(sent.map(({ report }) => report.state)).toEqual([
      'requested',
      'requested',
      'requested',
      'performing',
    ]);
    expect(warnings).toEqual([
      'could not share refueling requested, trying again in 30s: fetch failed',
    ]);
    expect(infos).toEqual(['turnaround services reach MyPreflight again']);
  });

  it('drops a change MyPreflight refuses and shares the next one', async () => {
    const { reporter, sent, warnings, timers, see } = await watching();
    reporter.failWith = [
      new RequestFailedError(
        `/api/v1/flight/${FLIGHT_ID}/turnaround-service`,
        422,
      ),
    ];

    await see(withState(captured, 'refueling', 'requested'));
    await see(withState(captured, 'gpu', 'requested'));

    expect(sent.map(({ report }) => report.service)).toEqual([
      'refueling',
      'gpu',
    ]);
    expect(timers).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it.each([
    [408, 'took too long'],
    [409, 'saw the flight change meanwhile'],
    [429, 'is overloaded'],
  ])('tries again when MyPreflight answers %i, as it %s', async (status) => {
    const { reporter, timers, see } = await watching();
    reporter.failWith = [
      new RequestFailedError(
        `/api/v1/flight/${FLIGHT_ID}/turnaround-service`,
        status,
      ),
    ];

    await see(withState(captured, 'refueling', 'requested'));

    expect(timers).toHaveLength(1);
  });

  it('drops what it could not share once the flight changes', async () => {
    const { publisher, reporter, sent, fire, see } = await watching();
    reporter.failWith = [new Error('fetch failed')];

    await see(withState(captured, 'refueling', 'requested'));
    publisher.setFlight(OTHER_FLIGHT_ID);
    await fire();

    expect(sent).toHaveLength(1);
  });
});
