export const RECORDING_CEILING_FT = 5_000;
export const FAST_BELOW_FT = 200;
export const FAST_ABOVE_KT = 40;
export const FAST_INTERVAL_MS = 100;
export const SLOW_INTERVAL_MS = 1_000;
export const CHUNK_SPAN_MS = 30_000;
export const CHUNK_MAX_SAMPLES = 300;
export const CHUNK_MAX_TOUCHDOWNS = 20;
const CHUNK_MAX_OFFSET_MS = 600_000;

export type ProfileSample = {
  sampledAt: number;
  latitude: number;
  longitude: number;
  altitude: number;
  height: number;
  groundElevation: number;
  groundSpeed: number;
  indicatedAirspeed: number;
  verticalSpeed: number;
  pitch: number;
  bank: number;
  heading: number;
  gForce: number;
  gearDown: boolean;
  flapsHandle: number;
  onGround: boolean;
  onRunway: boolean;
};

export type TouchdownReading = {
  verticalSpeed: number;
  pitch: number;
  bank: number;
  heading: number;
  latitude: number;
  longitude: number;
};

export type SimConditions = {
  readAt: number;
  simulationRate: number;
  slewActive: boolean;
  touchdown: TouchdownReading;
};

export type ProfileTouchdown = TouchdownReading & { offsetMs: number };

export type ProfileColumns = {
  offsetMs: number[];
  latitude: number[];
  longitude: number[];
  altitude: number[];
  onGround: boolean[];
  height: number[];
  groundElevation: number[];
  groundSpeed: number[];
  indicatedAirspeed: number[];
  verticalSpeed: number[];
  pitch: number[];
  bank: number[];
  heading: number[];
  gForce: number[];
  gearDown: boolean[];
  flapsHandle: number[];
  onRunway: boolean[];
  slewActive?: boolean[];
  simulationRate?: number[];
};

export type ProfileChunk = {
  startedAt: string;
  samples: ProfileColumns;
  touchdowns: ProfileTouchdown[];
};

type Row = {
  sample: ProfileSample;
  conditions: SimConditions | null;
};

type SeenTouchdown = TouchdownReading & { seenAt: number };

function isRolling(sample: ProfileSample): boolean {
  return sample.onGround && sample.groundSpeed > FAST_ABOVE_KT;
}

export function isRecorded(sample: ProfileSample): boolean {
  return (
    sample.onRunway ||
    isRolling(sample) ||
    (!sample.onGround && sample.height < RECORDING_CEILING_FT)
  );
}

export function recordingIntervalMs(sample: ProfileSample): number {
  const low = !sample.onGround && sample.height < FAST_BELOW_FT;
  const rolling = isRolling(sample);

  return low || rolling ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS;
}

export function fromSimPitch(degrees: number): number {
  return -degrees;
}

export function fromSimBank(degrees: number): number {
  return -degrees;
}

export function fromSimHeading(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

export function fromSimTouchdownSink(feetPerMinute: number): number {
  return -Math.abs(feetPerMinute);
}

export function isGearHandleDown(position: number): boolean {
  return position >= 0.5;
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;

  return Math.round(value * factor) / factor;
}

function isOnEarth(touchdown: TouchdownReading): boolean {
  return (
    Math.abs(touchdown.latitude) <= 90 && Math.abs(touchdown.longitude) <= 180
  );
}

function sameTouchdown(
  left: TouchdownReading,
  right: TouchdownReading,
): boolean {
  return (
    left.latitude === right.latitude &&
    left.longitude === right.longitude &&
    left.verticalSpeed === right.verticalSpeed
  );
}

export class ProfileRecorder {
  private rows: Row[] = [];
  private touchdowns: SeenTouchdown[] = [];
  private lastKeptAt = Number.NEGATIVE_INFINITY;
  private conditions: SimConditions | null = null;
  private touchdownBaseline: TouchdownReading | null = null;

  accept(sample: ProfileSample): ProfileChunk[] {
    if (!isRecorded(sample)) {
      this.lastKeptAt = Number.NEGATIVE_INFINITY;

      return this.completed();
    }

    if (sample.sampledAt - this.lastKeptAt < recordingIntervalMs(sample)) {
      return [];
    }

    const first = this.rows[0];
    const full =
      first !== undefined &&
      (this.rows.length >= CHUNK_MAX_SAMPLES ||
        sample.sampledAt - first.sample.sampledAt >= CHUNK_SPAN_MS);
    const done = full ? this.completed() : [];

    this.rows.push({ sample, conditions: this.conditions });
    this.lastKeptAt = sample.sampledAt;

    return done;
  }

  noteConditions(conditions: SimConditions): void {
    this.conditions = conditions;

    const baseline = this.touchdownBaseline;
    this.touchdownBaseline = conditions.touchdown;

    if (baseline === null || sameTouchdown(baseline, conditions.touchdown)) {
      return;
    }

    if (
      this.rows.length > 0 &&
      this.touchdowns.length < CHUNK_MAX_TOUCHDOWNS &&
      isOnEarth(conditions.touchdown)
    ) {
      this.touchdowns.push({
        ...conditions.touchdown,
        seenAt: conditions.readAt,
      });
    }
  }

  forgetSimulator(): void {
    this.conditions = null;
    this.touchdownBaseline = null;
  }

  flush(): ProfileChunk[] {
    this.lastKeptAt = Number.NEGATIVE_INFINITY;

    return this.completed();
  }

  private completed(): ProfileChunk[] {
    const rows = this.rows;
    const touchdowns = this.touchdowns;
    this.rows = [];
    this.touchdowns = [];

    return rows.length === 0 ? [] : [toChunk(rows, touchdowns)];
  }
}

function toChunk(rows: Row[], touchdowns: SeenTouchdown[]): ProfileChunk {
  const startedAt = rows[0]?.sample.sampledAt ?? 0;
  const samples = rows.map((row) => row.sample);
  const conditions = rows.map((row) => row.conditions);
  const known = conditions.every((entry) => entry !== null);

  return {
    startedAt: new Date(startedAt).toISOString(),
    samples: {
      offsetMs: samples.map((sample) =>
        Math.round(sample.sampledAt - startedAt),
      ),
      latitude: samples.map((sample) => round(sample.latitude, 6)),
      longitude: samples.map((sample) => round(sample.longitude, 6)),
      altitude: samples.map((sample) => round(sample.altitude, 1)),
      onGround: samples.map((sample) => sample.onGround),
      height: samples.map((sample) => round(sample.height, 1)),
      groundElevation: samples.map((sample) =>
        round(sample.groundElevation, 1),
      ),
      groundSpeed: samples.map((sample) => round(sample.groundSpeed, 1)),
      indicatedAirspeed: samples.map((sample) =>
        round(sample.indicatedAirspeed, 1),
      ),
      verticalSpeed: samples.map((sample) => round(sample.verticalSpeed, 1)),
      pitch: samples.map((sample) => round(sample.pitch, 2)),
      bank: samples.map((sample) => round(sample.bank, 2)),
      heading: samples.map((sample) => round(sample.heading, 2)),
      gForce: samples.map((sample) => round(sample.gForce, 3)),
      gearDown: samples.map((sample) => sample.gearDown),
      flapsHandle: samples.map((sample) =>
        Math.max(0, Math.round(sample.flapsHandle)),
      ),
      onRunway: samples.map((sample) => sample.onRunway),
      ...(known
        ? {
            slewActive: conditions.map((entry) => entry?.slewActive ?? false),
            simulationRate: conditions.map((entry) =>
              round(entry?.simulationRate ?? 1, 3),
            ),
          }
        : {}),
    },
    touchdowns: touchdowns.map((touchdown) => ({
      offsetMs: Math.min(
        CHUNK_MAX_OFFSET_MS,
        Math.max(0, Math.round(touchdown.seenAt - startedAt)),
      ),
      verticalSpeed: round(touchdown.verticalSpeed, 1),
      pitch: round(touchdown.pitch, 2),
      bank: round(touchdown.bank, 2),
      heading: round(touchdown.heading, 2),
      latitude: round(touchdown.latitude, 6),
      longitude: round(touchdown.longitude, 6),
    })),
  };
}
