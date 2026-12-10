import {
  gatePropertiesOf,
  MAX_GATE_PROPERTIES,
  parkedStandOf,
  standPositionOf,
} from './parked-stand';
import type { SimSample } from './sim-sample';

const SINCE = Date.parse('2026-12-09T21:48:59.481Z');

function sample(overrides: Partial<SimSample> = {}): SimSample {
  return {
    sampledAt: new Date(SINCE + 1_000),
    latitude: 52.3117,
    longitude: 4.7652,
    altitude: -11,
    groundSpeed: 0.02,
    track: 92,
    verticalRate: 0,
    isOnGround: true,
    transponderCodeBcd: 0x2000,
    aircraftIdentifier: 'ASXGS',
    ...overrides,
  };
}

describe('the stand GSX has the aircraft parked at', () => {
  it('names the airport, the parking and the properties of the gate', () => {
    expect(
      parkedStandOf('EHAM', 'E-Pier => Heavy | Gate E7', [
        'jetway',
        'max wingspan 66m',
      ]),
    ).toEqual({
      airport: 'EHAM',
      parking: 'E-Pier => Heavy | Gate E7',
      gateProperties: ['jetway', 'max wingspan 66m'],
    });
  });

  it('is unknown without an airport MyPreflight can look up', () => {
    expect(parkedStandOf(null, 'Gate E7', [])).toBeNull();
    expect(parkedStandOf('EHA', 'Gate E7', [])).toBeNull();
    expect(parkedStandOf('EH-AM', 'Gate E7', [])).toBeNull();
  });

  it('is unknown without a parking, or with one longer than MyPreflight takes', () => {
    expect(parkedStandOf('EHAM', null, [])).toBeNull();
    expect(parkedStandOf('EHAM', '  ', [])).toBeNull();
    expect(parkedStandOf('EHAM', 'G'.repeat(129), [])).toBeNull();
  });

  it('leaves out a gate property MyPreflight would refuse, rather than the whole stand', () => {
    expect(
      gatePropertiesOf(['  jetway ', '', 'x'.repeat(65), 'no bus']),
    ).toEqual(['jetway', 'no bus']);
  });

  it('keeps no more gate properties than MyPreflight takes', () => {
    const properties = Array.from(
      { length: 40 },
      (_, index) => `note ${index}`,
    );

    expect(gatePropertiesOf(properties)).toHaveLength(MAX_GATE_PROPERTIES);
  });
});

describe('the position of a parked aircraft', () => {
  it('is where the aircraft stands still on the ground', () => {
    expect(standPositionOf(sample(), SINCE)).toEqual({
      latitude: 52.3117,
      longitude: 4.7652,
    });
  });

  it('is unknown from a sample taken before GSX named the stand', () => {
    expect(
      standPositionOf(sample({ sampledAt: new Date(SINCE - 1) }), SINCE),
    ).toBeNull();
  });

  it('is unknown while the aircraft moves', () => {
    expect(standPositionOf(sample({ groundSpeed: 3.2 }), SINCE)).toBeNull();
  });

  it('is unknown off the ground', () => {
    expect(standPositionOf(sample({ isOnGround: false }), SINCE)).toBeNull();
  });

  it('is unknown without a sample', () => {
    expect(standPositionOf(null, SINCE)).toBeNull();
  });
});
