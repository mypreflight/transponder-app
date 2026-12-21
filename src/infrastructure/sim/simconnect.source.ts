import { access, constants } from 'node:fs/promises';
import {
  open,
  Protocol,
  SimConnectConstants,
  SimConnectDataType,
  SimConnectPeriod,
  type SimConnectConnection,
  type RecvException,
  type RecvSimObjectData,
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
import type { SimSample } from '../../domain/sim-sample';

const DEFINITION_ID = 1;
const REQUEST_ID = 1;
const CLIENT_NAME = 'MyPreflight transponder';

type VariableSpec = [name: string, unit: string, type: SimConnectDataType];

const VARIABLES: VariableSpec[] = [
  ['PLANE LATITUDE', 'degrees', SimConnectDataType.FLOAT64],
  ['PLANE LONGITUDE', 'degrees', SimConnectDataType.FLOAT64],
  ['INDICATED ALTITUDE', 'feet', SimConnectDataType.FLOAT64],
  ['GPS GROUND SPEED', 'knots', SimConnectDataType.FLOAT64],
  ['MAGNETIC COMPASS', 'degrees', SimConnectDataType.FLOAT64],
  ['VERTICAL SPEED', 'feet per minute', SimConnectDataType.FLOAT64],
  ['CONTACT POINT IS ON GROUND', 'bool', SimConnectDataType.INT32],
  ['TRANSPONDER CODE:1', 'number', SimConnectDataType.INT32],
];

const AIRCRAFT_IDENTIFIER_DEFINITION_ID = 2;
const AIRCRAFT_IDENTIFIER_REQUEST_ID = 2;

const PROFILE_DEFINITION_ID = 3;
const PROFILE_REQUEST_ID = 3;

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

const CONDITIONS_DEFINITION_ID = 4;
const CONDITIONS_REQUEST_ID = 4;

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

export type SimSourceHandlers = {
  onSample: (sample: SimSample) => void;
  onAircraftIdentifier: (identifier: string) => void;
  onProfileSample: (sample: ProfileSample) => void;
  onSimConditions: (conditions: SimConditions) => void;
  onReadingUnavailable: (reading: string, reason: string) => void;
  onClosed: () => void;
};

type OptionalReading = {
  name: string;
  definitionId: number;
  requestId: number;
  sendIds: Set<number>;
  available: boolean;
};

export type SimconnectRemote = {
  host: string;
  port: number;
};

export type PipeProbe = (path: string) => Promise<boolean>;

export const MSFS_PIPE = '\\\\.\\pipe\\Microsoft Flight Simulator\\SimConnect';

export class SimulatorNotRunningError extends Error {
  constructor() {
    super('The simulator is not running: its SimConnect pipe is absent.');
  }
}

async function pipeExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);

    return true;
  } catch {
    return false;
  }
}

export const PROTOCOLS: Protocol[] = [Protocol.SunRise, Protocol.KittyHawk];

export const PROTOCOL_NAMES: Record<number, string> = {
  [Protocol.SunRise]: 'SunRise (MSFS 2024)',
  [Protocol.KittyHawk]: 'KittyHawk (MSFS 2020)',
};

export type SimConnection = {
  application: string;
  protocol: Protocol;
};

export class SimconnectSource {
  private connection: SimConnectConnection | null = null;
  private aircraftIdentifier = '';

  constructor(
    private readonly remote: SimconnectRemote | null = null,
    private readonly protocols: Protocol[] = PROTOCOLS,
    private readonly probe: PipeProbe = pipeExists,
  ) {}

  async connect(handlers: SimSourceHandlers): Promise<SimConnection> {
    if (this.remote === null && !(await this.probe(MSFS_PIPE))) {
      throw new SimulatorNotRunningError();
    }

    const { recvOpen, handle, protocol } = await this.openAny();
    this.connection = handle;

    for (const [name, unit, type] of VARIABLES) {
      handle.addToDataDefinition(DEFINITION_ID, name, unit, type);
    }

    handle.addToDataDefinition(
      AIRCRAFT_IDENTIFIER_DEFINITION_ID,
      'ATC ID',
      null,
      SimConnectDataType.STRING32,
    );

    handle.requestDataOnSimObject(
      REQUEST_ID,
      DEFINITION_ID,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.SECOND,
    );

    handle.requestDataOnSimObject(
      AIRCRAFT_IDENTIFIER_REQUEST_ID,
      AIRCRAFT_IDENTIFIER_DEFINITION_ID,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.SECOND,
    );

    const profile = defineFrameReading(
      handle,
      'the takeoff and landing profile',
      PROFILE_DEFINITION_ID,
      PROFILE_REQUEST_ID,
      PROFILE_VARIABLES,
    );
    const conditions = defineFrameReading(
      handle,
      'the simulation rate, slew and touchdown values',
      CONDITIONS_DEFINITION_ID,
      CONDITIONS_REQUEST_ID,
      CONDITIONS_VARIABLES,
    );
    const optional = [profile, conditions];

    const withdraw = (reading: OptionalReading, reason: string): void => {
      if (!reading.available) {
        return;
      }

      reading.available = false;
      handle.requestDataOnSimObject(
        reading.requestId,
        reading.definitionId,
        SimConnectConstants.OBJECT_ID_USER,
        SimConnectPeriod.NEVER,
      );
      handlers.onReadingUnavailable(reading.name, reason);
    };

    handle.on('exception', (recv: RecvException) => {
      const reading = optional.find((entry) => entry.sendIds.has(recv.sendId));

      if (reading !== undefined) {
        withdraw(
          reading,
          `the simulator refused variable ${recv.index} of it (${recv.exceptionName})`,
        );
      }
    });

    handle.on('simObjectData', (recv: RecvSimObjectData) => {
      const reading = optional.find(
        (entry) => entry.requestId === recv.requestID,
      );

      if (reading !== undefined) {
        if (!reading.available) {
          return;
        }

        try {
          if (reading === profile) {
            handlers.onProfileSample(readProfileSample(recv));
          } else {
            handlers.onSimConditions(readSimConditions(recv));
          }
        } catch (error) {
          withdraw(
            reading,
            `its data could not be read (${error instanceof Error ? error.message : String(error)})`,
          );
        }

        return;
      }

      if (recv.requestID === AIRCRAFT_IDENTIFIER_REQUEST_ID) {
        const identifier = recv.data.readString32().trim();

        if (identifier !== this.aircraftIdentifier) {
          this.aircraftIdentifier = identifier;
          handlers.onAircraftIdentifier(identifier);
        }

        return;
      }

      if (recv.requestID !== REQUEST_ID) {
        return;
      }

      handlers.onSample(readSample(recv));
    });

    handle.on('quit', () => {
      this.connection = null;
      handlers.onClosed();
    });

    handle.on('close', () => {
      this.connection = null;
      handlers.onClosed();
    });

    return {
      application: `${recvOpen.applicationName} ${recvOpen.applicationVersionMajor}.${recvOpen.applicationVersionMinor}`,
      protocol,
    };
  }

  disconnect(): void {
    this.connection?.close();
    this.connection = null;
  }

  private async openAny(): Promise<{
    recvOpen: Awaited<ReturnType<typeof open>>['recvOpen'];
    handle: SimConnectConnection;
    protocol: Protocol;
  }> {
    let lastError: unknown = new SimulatorNotRunningError();

    for (const protocol of this.protocols) {
      try {
        const opened =
          this.remote === null
            ? await open(CLIENT_NAME, protocol)
            : await open(CLIENT_NAME, protocol, {
                host: this.remote.host,
                port: this.remote.port,
              });

        return { ...opened, protocol };
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError;
  }
}

function defineFrameReading(
  handle: SimConnectConnection,
  name: string,
  definitionId: number,
  requestId: number,
  variables: VariableSpec[],
): OptionalReading {
  const sendIds = new Set<number>();

  for (const [variable, unit, type] of variables) {
    sendIds.add(handle.addToDataDefinition(definitionId, variable, unit, type));
  }

  sendIds.add(
    handle.requestDataOnSimObject(
      requestId,
      definitionId,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.SIM_FRAME,
    ),
  );

  return { name, definitionId, requestId, sendIds, available: true };
}

function finite(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error('the simulator sent a value that is not a number');
  }

  return value;
}

export function readProfileSample(recv: RecvSimObjectData): ProfileSample {
  return {
    sampledAt: Date.now(),
    latitude: finite(recv.data.readFloat64()),
    longitude: finite(recv.data.readFloat64()),
    altitude: finite(recv.data.readFloat64()),
    height: finite(recv.data.readFloat64()),
    groundElevation: finite(recv.data.readFloat64()),
    groundSpeed: finite(recv.data.readFloat64()),
    indicatedAirspeed: finite(recv.data.readFloat64()),
    verticalSpeed: finite(recv.data.readFloat64()),
    pitch: fromSimPitch(finite(recv.data.readFloat64())),
    bank: fromSimBank(finite(recv.data.readFloat64())),
    heading: fromSimHeading(finite(recv.data.readFloat64())),
    gForce: finite(recv.data.readFloat64()),
    gearDown: isGearHandleDown(finite(recv.data.readFloat64())),
    flapsHandle: recv.data.readInt32(),
    onGround: recv.data.readInt32() === 1,
    onRunway: recv.data.readInt32() === 1,
  };
}

export function readSimConditions(recv: RecvSimObjectData): SimConditions {
  return {
    readAt: Date.now(),
    simulationRate: finite(recv.data.readFloat64()),
    slewActive: recv.data.readInt32() === 1,
    touchdown: {
      verticalSpeed: fromSimTouchdownSink(finite(recv.data.readFloat64())),
      pitch: fromSimPitch(finite(recv.data.readFloat64())),
      bank: fromSimBank(finite(recv.data.readFloat64())),
      heading: fromSimHeading(finite(recv.data.readFloat64())),
      latitude: finite(recv.data.readFloat64()),
      longitude: finite(recv.data.readFloat64()),
    },
  };
}

function readSample(recv: RecvSimObjectData): SimSample {
  return {
    sampledAt: new Date(),
    latitude: recv.data.readFloat64(),
    longitude: recv.data.readFloat64(),
    altitude: recv.data.readFloat64(),
    groundSpeed: recv.data.readFloat64(),
    track: recv.data.readFloat64(),
    verticalRate: recv.data.readFloat64(),
    isOnGround: recv.data.readInt32() === 1,
    transponderCodeBcd: recv.data.readInt32(),
    aircraftIdentifier: '',
  };
}
