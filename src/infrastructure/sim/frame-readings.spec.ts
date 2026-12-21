import { SimConnectPeriod } from 'node-simconnect';
import type {
  ProfileSample,
  SimConditions,
} from '../../domain/profile-recording';
import {
  CONDITIONS_REQUEST_ID,
  CONDITIONS_VARIABLES,
  type FrameData,
  FrameReadings,
  PROFILE_REQUEST_ID,
  PROFILE_VARIABLES,
} from './frame-readings';

const NOW = Date.parse('2026-12-21T10:00:00.000Z');

type Request = { requestId: number; period: SimConnectPeriod };

function setup() {
  let nextSendId = 0;
  const definitions = new Map<number, string[]>();
  const requests: Request[] = [];
  const samples: ProfileSample[] = [];
  const conditions: SimConditions[] = [];
  const unavailable: string[] = [];
  const handle = {
    addToDataDefinition(definitionId: number, name: string): number {
      definitions.set(definitionId, [
        ...(definitions.get(definitionId) ?? []),
        name,
      ]);
      nextSendId += 1;

      return nextSendId;
    },
    requestDataOnSimObject(
      requestId: number,
      _definitionId: number,
      _objectId: number,
      period: SimConnectPeriod,
    ): number {
      requests.push({ requestId, period });
      nextSendId += 1;

      return nextSendId;
    },
  };
  const readings = new FrameReadings(
    handle as never,
    {
      onProfileSample: (sample) => samples.push(sample),
      onSimConditions: (entry) => conditions.push(entry),
      onReadingUnavailable: (reading, reason) =>
        unavailable.push(`${reading}: ${reason}`),
    },
    () => NOW,
  );

  return { readings, requests, samples, conditions, unavailable };
}

function frame(floats: number[], ints: number[], order: string): FrameData {
  const queue = { floats: [...floats], ints: [...ints] };
  const steps = [...order];

  const next = (kind: 'f' | 'i'): number => {
    if (steps.shift() !== kind) {
      throw new RangeError('read past the end of the data');
    }

    const value = kind === 'f' ? queue.floats.shift() : queue.ints.shift();

    if (value === undefined) {
      throw new RangeError('read past the end of the data');
    }

    return value;
  };

  return {
    readFloat64: () => next('f'),
    readInt32: () => next('i'),
  } as FrameData;
}

const PROFILE_FLOATS = [
  40.63, -73.77, 32.5, 0, 12.1, 132, 138, -168, -5, -0.4, 301.1, 1.18, 1,
];

function profileFrame(floats: number[] = PROFILE_FLOATS): FrameData {
  return frame(floats, [3, 1, 1], 'fffffffffffffiii');
}

function conditionsFrame(): FrameData {
  return frame(
    [1, 168.4, -5.02, -0.41, 301.14, 40.630048, -73.776309],
    [0],
    'fiffffff',
  );
}

describe('FrameReadings', () => {
  it('asks for the profile and the conditions every sim frame, in the units the API takes', () => {
    const { requests } = setup();

    expect(requests).toEqual([
      { requestId: PROFILE_REQUEST_ID, period: SimConnectPeriod.SIM_FRAME },
      { requestId: CONDITIONS_REQUEST_ID, period: SimConnectPeriod.SIM_FRAME },
    ]);
    expect(PROFILE_VARIABLES.map(([, unit]) => unit)).not.toContain('radians');
    expect(CONDITIONS_VARIABLES.map(([, unit]) => unit)).not.toContain(
      'radians',
    );
  });

  it('reads a profile sample with the signs the API takes', () => {
    const { readings, samples } = setup();

    readings.read(PROFILE_REQUEST_ID, profileFrame());

    expect(samples).toEqual([
      {
        sampledAt: NOW,
        latitude: 40.63,
        longitude: -73.77,
        altitude: 32.5,
        height: 0,
        groundElevation: 12.1,
        groundSpeed: 132,
        indicatedAirspeed: 138,
        verticalSpeed: -168,
        pitch: 5,
        bank: 0.4,
        heading: 301.1,
        gForce: 1.18,
        gearDown: true,
        flapsHandle: 3,
        onGround: true,
        onRunway: true,
      },
    ]);
  });

  it('reads the touchdown the simulator holds as sinking, nose up and right wing down positive', () => {
    const { readings, conditions } = setup();

    readings.read(CONDITIONS_REQUEST_ID, conditionsFrame());

    expect(conditions).toEqual([
      {
        readAt: NOW,
        simulationRate: 1,
        slewActive: false,
        touchdown: {
          verticalSpeed: -168.4,
          pitch: 5.02,
          bank: 0.41,
          heading: 301.14,
          latitude: 40.630048,
          longitude: -73.776309,
        },
      },
    ]);
  });

  it('skips a frame with a value that is not a number and keeps reading', () => {
    const { readings, samples, unavailable } = setup();
    const broken = [...PROFILE_FLOATS];
    broken[5] = Number.NaN;

    readings.read(PROFILE_REQUEST_ID, profileFrame(broken));
    readings.read(PROFILE_REQUEST_ID, profileFrame());

    expect(samples).toHaveLength(1);
    expect(unavailable).toEqual([]);
  });

  it('stops only the reading whose variable the simulator refused', () => {
    const { readings, requests, samples, conditions, unavailable } = setup();

    readings.noteException(5, 4, 'NAME_UNRECOGNIZED');
    readings.read(PROFILE_REQUEST_ID, profileFrame());
    readings.read(CONDITIONS_REQUEST_ID, conditionsFrame());

    expect(samples).toEqual([]);
    expect(conditions).toHaveLength(1);
    expect(unavailable).toEqual([
      'the takeoff and landing profile: the simulator refused variable 4 of it (NAME_UNRECOGNIZED)',
    ]);
    expect(requests.at(-1)).toEqual({
      requestId: PROFILE_REQUEST_ID,
      period: SimConnectPeriod.NEVER,
    });
  });

  it('stops a reading whose data is shorter than its definition', () => {
    const { readings, conditions, unavailable } = setup();

    readings.read(CONDITIONS_REQUEST_ID, frame([1], [0], 'fiffffff'));
    readings.read(CONDITIONS_REQUEST_ID, conditionsFrame());

    expect(conditions).toEqual([]);
    expect(unavailable).toHaveLength(1);
  });

  it('ignores an exception for a call that is not one of its own', () => {
    const { readings, unavailable } = setup();

    readings.noteException(999, 0, 'ERROR');

    expect(unavailable).toEqual([]);
  });
});
