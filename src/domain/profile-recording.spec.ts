import {
  CHUNK_MAX_SAMPLES,
  CHUNK_MAX_TOUCHDOWNS,
  fromSimBank,
  fromSimHeading,
  fromSimPitch,
  fromSimTouchdownSink,
  isGearHandleDown,
  isRecorded,
  type ProfileSample,
  ProfileRecorder,
  recordingIntervalMs,
  type SimConditions,
  type TouchdownReading,
} from './profile-recording';

const START = Date.parse('2026-12-21T10:00:00.000Z');

function sample(overrides: Partial<ProfileSample> = {}): ProfileSample {
  return {
    sampledAt: START,
    latitude: 50.0326,
    longitude: 8.53463,
    altitude: 364,
    height: 0,
    groundElevation: 364,
    groundSpeed: 0,
    indicatedAirspeed: 0,
    verticalSpeed: 0,
    pitch: 0,
    bank: 0,
    heading: 69.6,
    gForce: 1,
    gearDown: true,
    flapsHandle: 2,
    onGround: true,
    onRunway: true,
    ...overrides,
  };
}

function airborne(at: number, height: number): ProfileSample {
  return sample({
    sampledAt: at,
    height,
    altitude: 364 + height,
    onGround: false,
    onRunway: false,
    groundSpeed: 150,
  });
}

const LANDED: TouchdownReading = {
  verticalSpeed: -168.4,
  pitch: 5.02,
  bank: 0.41,
  heading: 301.14,
  latitude: 40.630048,
  longitude: -73.776309,
};

function conditions(
  readAt: number,
  touchdown: TouchdownReading = LANDED,
): SimConditions {
  return { readAt, simulationRate: 1, slewActive: false, touchdown };
}

describe('the recording window', () => {
  it('records on a runway and below 5,000 ft in the air, never on a taxiway or higher', () => {
    expect(isRecorded(sample())).toBe(true);
    expect(isRecorded(sample({ onRunway: false }))).toBe(false);
    expect(isRecorded(airborne(START, 4_999))).toBe(true);
    expect(isRecorded(airborne(START, 5_000))).toBe(false);
  });

  it('records a takeoff or landing roll the scenery does not mark as a runway', () => {
    const rolling = sample({ onRunway: false, groundSpeed: 120 });

    expect(isRecorded(rolling)).toBe(true);
    expect(recordingIntervalMs(rolling)).toBe(100);
    expect(isRecorded(sample({ onRunway: false, groundSpeed: 25 }))).toBe(
      false,
    );
  });

  it('records ten times a second below 200 ft and on the runway above 40 kt, once a second otherwise', () => {
    expect(recordingIntervalMs(airborne(START, 150))).toBe(100);
    expect(recordingIntervalMs(airborne(START, 250))).toBe(1_000);
    expect(recordingIntervalMs(sample({ groundSpeed: 41 }))).toBe(100);
    expect(recordingIntervalMs(sample({ groundSpeed: 12 }))).toBe(1_000);
  });
});

describe('reading the simulator', () => {
  it('turns nose up and right bank positive', () => {
    expect(fromSimPitch(-5)).toBe(5);
    expect(fromSimBank(-2)).toBe(2);
  });

  it('keeps headings between 0 and 360', () => {
    expect(fromSimHeading(-10)).toBe(350);
    expect(fromSimHeading(370)).toBe(10);
  });

  it('reports a touchdown as sinking whatever sign the simulator gives it', () => {
    expect(fromSimTouchdownSink(168.4)).toBe(-168.4);
    expect(fromSimTouchdownSink(-168.4)).toBe(-168.4);
  });

  it('counts the gear handle as down from half way', () => {
    expect(isGearHandleDown(1)).toBe(true);
    expect(isGearHandleDown(0.5)).toBe(true);
    expect(isGearHandleDown(0)).toBe(false);
  });
});

describe('ProfileRecorder', () => {
  it('keeps samples at the rate of the moment, timed from the first one', () => {
    const recorder = new ProfileRecorder();

    for (let at = START; at < START + 2_000; at += 20) {
      recorder.accept(airborne(at, 150));
    }

    const [chunk] = recorder.flush();

    expect(chunk?.startedAt).toBe('2026-12-21T10:00:00.000Z');
    expect(chunk?.samples.offsetMs).toEqual(
      Array.from({ length: 20 }, (_, index) => index * 100),
    );
  });

  it('closes a chunk after 30 seconds', () => {
    const recorder = new ProfileRecorder();
    const done = [];

    for (let at = START; at <= START + 30_000; at += 1_000) {
      done.push(...recorder.accept(airborne(at, 3_000)));
    }

    expect(done).toHaveLength(1);
    expect(done[0]?.samples.offsetMs).toHaveLength(30);
    expect(recorder.flush()[0]?.startedAt).toBe('2026-12-21T10:00:30.000Z');
  });

  it(`closes a chunk at ${CHUNK_MAX_SAMPLES} samples`, () => {
    const recorder = new ProfileRecorder();
    const done = [];

    for (let index = 0; index <= CHUNK_MAX_SAMPLES; index += 1) {
      done.push(...recorder.accept(airborne(START + index * 100, 100)));
    }

    expect(done).toHaveLength(1);
    expect(done[0]?.samples.offsetMs).toHaveLength(CHUNK_MAX_SAMPLES);
  });

  it('closes a chunk when the aircraft leaves the window', () => {
    const recorder = new ProfileRecorder();

    recorder.accept(sample({ sampledAt: START, groundSpeed: 20 }));
    const done = recorder.accept(
      sample({ sampledAt: START + 1_000, onRunway: false }),
    );

    expect(done).toHaveLength(1);
    expect(recorder.flush()).toEqual([]);
  });

  it('writes every column at fixed precision', () => {
    const recorder = new ProfileRecorder();

    recorder.noteConditions(conditions(START));
    recorder.accept(
      sample({
        latitude: 50.03260049,
        altitude: 364.04,
        pitch: 8.4567,
        gForce: 1.06349,
        flapsHandle: 2,
      }),
    );

    expect(recorder.flush()[0]?.samples).toEqual({
      offsetMs: [0],
      latitude: [50.0326],
      longitude: [8.53463],
      altitude: [364],
      onGround: [true],
      height: [0],
      groundElevation: [364],
      groundSpeed: [0],
      indicatedAirspeed: [0],
      verticalSpeed: [0],
      pitch: [8.46],
      bank: [0],
      heading: [69.6],
      gForce: [1.063],
      gearDown: [true],
      flapsHandle: [2],
      onRunway: [true],
      slewActive: [false],
      simulationRate: [1],
    });
  });

  it('leaves out the simulation rate and slew until the simulator has given them', () => {
    const recorder = new ProfileRecorder();

    recorder.accept(sample());
    recorder.noteConditions(conditions(START + 500));
    recorder.accept(sample({ sampledAt: START + 1_000 }));

    const samples = recorder.flush()[0]?.samples;

    expect(samples).not.toHaveProperty('slewActive');
    expect(samples).not.toHaveProperty('simulationRate');
  });

  it('takes the touchdown values held from before as a baseline, never as a touchdown', () => {
    const recorder = new ProfileRecorder();

    recorder.noteConditions(conditions(START));
    recorder.accept(airborne(START, 20));
    recorder.noteConditions(conditions(START + 100));

    expect(recorder.flush()[0]?.touchdowns).toEqual([]);
  });

  it('reports a touchdown the simulator records while recording, timed in its chunk', () => {
    const recorder = new ProfileRecorder();
    const earlier = { ...LANDED, latitude: 50.0, longitude: 8.5 };

    recorder.noteConditions(conditions(START, earlier));
    recorder.accept(airborne(START, 20));
    recorder.noteConditions(conditions(START + 1_234));

    expect(recorder.flush()[0]?.touchdowns).toEqual([
      { ...LANDED, offsetMs: 1_234 },
    ]);
  });

  it(`keeps at most ${CHUNK_MAX_TOUCHDOWNS} touchdowns in a chunk, the first ones`, () => {
    const recorder = new ProfileRecorder();

    recorder.noteConditions(conditions(START, { ...LANDED, latitude: 0 }));
    recorder.accept(airborne(START, 20));

    for (let index = 1; index <= CHUNK_MAX_TOUCHDOWNS + 5; index += 1) {
      recorder.noteConditions(
        conditions(START + index, { ...LANDED, latitude: index / 1_000 }),
      );
    }

    const touchdowns = recorder.flush()[0]?.touchdowns ?? [];

    expect(touchdowns).toHaveLength(CHUNK_MAX_TOUCHDOWNS);
    expect(touchdowns[0]?.offsetMs).toBe(1);
  });

  it('leaves out a touchdown whose position is off the earth', () => {
    const recorder = new ProfileRecorder();

    recorder.noteConditions(conditions(START, { ...LANDED, latitude: 0 }));
    recorder.accept(airborne(START, 20));
    recorder.noteConditions(
      conditions(START + 100, { ...LANDED, latitude: 0.709 * 180 }),
    );

    expect(recorder.flush()[0]?.touchdowns).toEqual([]);
  });

  it('ignores a touchdown seen while nothing is being recorded', () => {
    const recorder = new ProfileRecorder();
    const earlier = { ...LANDED, latitude: 50.0, longitude: 8.5 };

    recorder.noteConditions(conditions(START, earlier));
    recorder.noteConditions(conditions(START + 100));
    recorder.accept(airborne(START + 200, 20));

    expect(recorder.flush()[0]?.touchdowns).toEqual([]);
  });

  it('takes a new baseline once the simulator is forgotten', () => {
    const recorder = new ProfileRecorder();
    const earlier = { ...LANDED, latitude: 50.0, longitude: 8.5 };

    recorder.noteConditions(conditions(START, earlier));
    recorder.forgetSimulator();
    recorder.accept(airborne(START, 20));
    recorder.noteConditions(conditions(START + 100));

    expect(recorder.flush()[0]?.touchdowns).toEqual([]);
  });
});
