import {
  countsOf,
  handlingStateOf,
  isHandledService,
  NO_COUNTS,
  rememberCounts,
  sameCounts,
  settleHandlingState,
} from './ground-handling';
import type { GroundService } from './ground-services';

function boarding(overrides: Partial<GroundService> = {}): GroundService {
  return {
    id: 'boarding',
    state: 'performing',
    phase: null,
    operator: null,
    passengers: { done: 87, total: 180 },
    bagsPercent: 60,
    cargo: [
      { hold: 'front', unit: 'ULDs', done: 12, total: 20, trip: 3, trips: 5 },
    ],
    fuel: null,
    ...overrides,
  };
}

describe('the services shared as ground handling', () => {
  it('are boarding and deboarding only', () => {
    expect(isHandledService('boarding')).toBe(true);
    expect(isHandledService('deboarding')).toBe(true);
    expect(isHandledService('refueling')).toBe(false);
  });

  it('never include a service GSX only offers', () => {
    expect(handlingStateOf('requestable')).toBeNull();
    expect(handlingStateOf(null)).toBeNull();
    expect(handlingStateOf('performing')).toBe('performing');
  });
});

describe('settleHandlingState', () => {
  it('keeps a completed service completed when GSX bypasses it at pushback', () => {
    expect(settleHandlingState('completed', 'bypassed')).toBe('completed');
  });

  it('ignores a bypass of a service that never ran', () => {
    expect(settleHandlingState(null, 'bypassed')).toBeNull();
  });

  it('reports a bypass of a service that was running', () => {
    expect(settleHandlingState('performing', 'bypassed')).toBe('bypassed');
  });

  it('follows GSX otherwise', () => {
    expect(settleHandlingState('completed', 'requested')).toBe('requested');
  });
});

describe('countsOf', () => {
  it('takes the passengers, bags and holds as GSX counts them', () => {
    expect(countsOf(boarding())).toEqual({
      passengers: { done: 87, total: 180 },
      bagsPercent: 60,
      holds: [
        {
          hold: 'front',
          unit: 'ULDs',
          done: 12,
          total: 20,
          trip: 3,
          trips: 5,
        },
      ],
    });
  });

  it('sends whole numbers within the bounds the API accepts', () => {
    expect(
      countsOf(
        boarding({
          passengers: { done: 3.6, total: -2 },
          bagsPercent: 104,
          cargo: [
            {
              hold: 'rear',
              unit: 'ULDs',
              done: 1,
              total: 2,
              trip: 0,
              trips: 2.4,
            },
          ],
        }),
      ),
    ).toEqual({
      passengers: { done: 4, total: 0 },
      bagsPercent: 100,
      holds: [
        { hold: 'rear', unit: 'ULDs', done: 1, total: 2, trip: null, trips: 2 },
      ],
    });
  });

  it('leaves out a hold without a name and shortens long labels', () => {
    const long = 'x'.repeat(40);

    expect(
      countsOf(
        boarding({
          cargo: [
            {
              hold: ' ',
              unit: 'ULDs',
              done: 1,
              total: 2,
              trip: null,
              trips: null,
            },
            {
              hold: long,
              unit: long,
              done: 1,
              total: 2,
              trip: null,
              trips: null,
            },
          ],
        }),
      ).holds,
    ).toEqual([
      {
        hold: 'x'.repeat(32),
        unit: 'x'.repeat(32),
        done: 1,
        total: 2,
        trip: null,
        trips: null,
      },
    ]);
  });
});

describe('rememberCounts', () => {
  it('keeps the last counts when GSX stops publishing them', () => {
    const seen = countsOf(boarding());

    expect(rememberCounts(seen, NO_COUNTS)).toEqual(seen);
  });

  it('takes newer counts as they come', () => {
    const earlier = countsOf(boarding());
    const later = countsOf(
      boarding({ passengers: { done: 90, total: 180 }, cargo: [] }),
    );

    expect(rememberCounts(earlier, later)).toEqual({
      ...earlier,
      passengers: { done: 90, total: 180 },
    });
  });

  it('compares counts by value', () => {
    expect(sameCounts(countsOf(boarding()), countsOf(boarding()))).toBe(true);
    expect(
      sameCounts(countsOf(boarding()), countsOf(boarding({ bagsPercent: 61 }))),
    ).toBe(false);
  });
});
