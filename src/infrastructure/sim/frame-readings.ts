import {
  type RecvSimObjectData,
  type SimConnectConnection,
  SimConnectConstants,
  SimConnectDataType,
  SimConnectPeriod,
} from 'node-simconnect';
import {
  fromSimBank,
  fromSimHeading,
  fromSimPitch,
  fromSimTouchdownSink,
  isGearHandleDown,
  type ProfileSample,
  type SimConditions,
} from '../../domain/profile-recording';

type VariableSpec = [name: string, unit: string, type: SimConnectDataType];

export const PROFILE_DEFINITION_ID = 3;
export const PROFILE_REQUEST_ID = 3;

export const PROFILE_VARIABLES: VariableSpec[] = [
  ['PLANE LATITUDE', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE LONGITUDE', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE ALTITUDE', 'feet', SimConnectDataType.FLOAT64],
  ['PLANE ALT ABOVE GROUND MINUS CG', 'feet', SimConnectDataType.FLOAT64],
  ['GROUND ALTITUDE', 'feet', SimConnectDataType.FLOAT64],
  ['GPS GROUND SPEED', 'knots', SimConnectDataType.FLOAT64],
  ['AIRSPEED INDICATED', 'knots', SimConnectDataType.FLOAT64],
  ['VERTICAL SPEED', 'feet per minute', SimConnectDataType.FLOAT64],
  ['PLANE PITCH DEGREES', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE BANK DEGREES', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE HEADING DEGREES TRUE', 'degrees', SimConnectDataType.FLOAT64],
  ['G FORCE', 'gforce', SimConnectDataType.FLOAT64],
  ['GEAR HANDLE POSITION', 'percent over 100', SimConnectDataType.FLOAT64],
  ['FLAPS HANDLE INDEX', 'number', SimConnectDataType.INT32],
  ['SIM ON GROUND', 'bool', SimConnectDataType.INT32],
  ['ON ANY RUNWAY', 'bool', SimConnectDataType.INT32],
];

export const CONDITIONS_DEFINITION_ID = 4;
export const CONDITIONS_REQUEST_ID = 4;

export const CONDITIONS_VARIABLES: VariableSpec[] = [
  ['SIMULATION RATE', 'number', SimConnectDataType.FLOAT64],
  ['IS SLEW ACTIVE', 'bool', SimConnectDataType.INT32],
  [
    'PLANE TOUCHDOWN NORMAL VELOCITY',
    'feet per minute',
    SimConnectDataType.FLOAT64,
  ],
  ['PLANE TOUCHDOWN PITCH DEGREES', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE TOUCHDOWN BANK DEGREES', 'degrees', SimConnectDataType.FLOAT64],
  [
    'PLANE TOUCHDOWN HEADING DEGREES TRUE',
    'degrees',
    SimConnectDataType.FLOAT64,
  ],
  ['PLANE TOUCHDOWN LATITUDE', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE TOUCHDOWN LONGITUDE', 'degrees', SimConnectDataType.FLOAT64],
];

export type FrameReadingHandle = Pick<
  SimConnectConnection,
  'addToDataDefinition' | 'requestDataOnSimObject'
>;

export type FrameData = Pick<
  RecvSimObjectData['data'],
  'readFloat64' | 'readInt32'
>;

export type FrameReadingHandlers = {
  onProfileSample: (sample: ProfileSample) => void;
  onSimConditions: (conditions: SimConditions) => void;
  onReadingUnavailable: (reading: string, reason: string) => void;
};

type FrameReading = {
  name: string;
  definitionId: number;
  requestId: number;
  sendIds: Set<number>;
  available: boolean;
  read: (data: FrameData, now: number) => void;
};

export class FrameReadings {
  private readonly readings: FrameReading[];

  constructor(
    private readonly handle: FrameReadingHandle,
    private readonly handlers: FrameReadingHandlers,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.readings = [
      this.define(
        'the takeoff and landing profile',
        PROFILE_DEFINITION_ID,
        PROFILE_REQUEST_ID,
        PROFILE_VARIABLES,
        (data, now) => {
          const sample = readProfileSample(data, now);

          if (sample !== null) {
            this.handlers.onProfileSample(sample);
          }
        },
      ),
      this.define(
        'the simulation rate, slew and touchdown values',
        CONDITIONS_DEFINITION_ID,
        CONDITIONS_REQUEST_ID,
        CONDITIONS_VARIABLES,
        (data, now) => {
          const conditions = readSimConditions(data, now);

          if (conditions !== null) {
            this.handlers.onSimConditions(conditions);
          }
        },
      ),
    ];
  }

  handlesRequest(requestId: number): boolean {
    return this.readings.some((reading) => reading.requestId === requestId);
  }

  noteException(sendId: number, index: number, exceptionName: string): void {
    const reading = this.readings.find((entry) => entry.sendIds.has(sendId));

    if (reading !== undefined) {
      this.withdraw(
        reading,
        `the simulator refused variable ${index} of it (${exceptionName})`,
      );
    }
  }

  read(requestId: number, data: FrameData): void {
    const reading = this.readings.find(
      (entry) => entry.requestId === requestId,
    );

    if (reading === undefined || !reading.available) {
      return;
    }

    try {
      reading.read(data, this.now());
    } catch (error) {
      this.withdraw(
        reading,
        `its data could not be read (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  private define(
    name: string,
    definitionId: number,
    requestId: number,
    variables: VariableSpec[],
    read: FrameReading['read'],
  ): FrameReading {
    const sendIds = new Set<number>();

    for (const [variable, unit, type] of variables) {
      sendIds.add(
        this.handle.addToDataDefinition(definitionId, variable, unit, type),
      );
    }

    sendIds.add(
      this.handle.requestDataOnSimObject(
        requestId,
        definitionId,
        SimConnectConstants.OBJECT_ID_USER,
        SimConnectPeriod.SIM_FRAME,
      ),
    );

    return { name, definitionId, requestId, sendIds, available: true, read };
  }

  private withdraw(reading: FrameReading, reason: string): void {
    if (!reading.available) {
      return;
    }

    reading.available = false;
    this.handle.requestDataOnSimObject(
      reading.requestId,
      reading.definitionId,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.NEVER,
    );
    this.handlers.onReadingUnavailable(reading.name, reason);
  }
}

function allFinite(...values: number[]): boolean {
  return values.every((value) => Number.isFinite(value));
}

export function readProfileSample(
  data: FrameData,
  now: number,
): ProfileSample | null {
  const latitude = data.readFloat64();
  const longitude = data.readFloat64();
  const altitude = data.readFloat64();
  const height = data.readFloat64();
  const groundElevation = data.readFloat64();
  const groundSpeed = data.readFloat64();
  const indicatedAirspeed = data.readFloat64();
  const verticalSpeed = data.readFloat64();
  const pitch = data.readFloat64();
  const bank = data.readFloat64();
  const heading = data.readFloat64();
  const gForce = data.readFloat64();
  const gearHandle = data.readFloat64();
  const flapsHandle = data.readInt32();
  const onGround = data.readInt32() === 1;
  const onRunway = data.readInt32() === 1;

  if (
    !allFinite(
      latitude,
      longitude,
      altitude,
      height,
      groundElevation,
      groundSpeed,
      indicatedAirspeed,
      verticalSpeed,
      pitch,
      bank,
      heading,
      gForce,
      gearHandle,
    )
  ) {
    return null;
  }

  return {
    sampledAt: now,
    latitude,
    longitude,
    altitude,
    height,
    groundElevation,
    groundSpeed,
    indicatedAirspeed,
    verticalSpeed,
    pitch: fromSimPitch(pitch),
    bank: fromSimBank(bank),
    heading: fromSimHeading(heading),
    gForce,
    gearDown: isGearHandleDown(gearHandle),
    flapsHandle,
    onGround,
    onRunway,
  };
}

export function readSimConditions(
  data: FrameData,
  now: number,
): SimConditions | null {
  const simulationRate = data.readFloat64();
  const slewActive = data.readInt32() === 1;
  const verticalSpeed = data.readFloat64();
  const pitch = data.readFloat64();
  const bank = data.readFloat64();
  const heading = data.readFloat64();
  const latitude = data.readFloat64();
  const longitude = data.readFloat64();

  if (
    !allFinite(
      simulationRate,
      verticalSpeed,
      pitch,
      bank,
      heading,
      latitude,
      longitude,
    )
  ) {
    return null;
  }

  return {
    readAt: now,
    simulationRate,
    slewActive,
    touchdown: {
      verticalSpeed: fromSimTouchdownSink(verticalSpeed),
      pitch: fromSimPitch(pitch),
      bank: fromSimBank(bank),
      heading: fromSimHeading(heading),
      latitude,
      longitude,
    },
  };
}
