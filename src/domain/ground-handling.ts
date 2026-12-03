import { isDeepStrictEqual } from 'node:util';
import type {
  CargoHold,
  GroundService,
  PassengerProgress,
  ServiceId,
  ServiceState,
} from './ground-services';

const HANDLED_SERVICES = [
  'boarding',
  'deboarding',
] as const satisfies readonly ServiceId[];

const HANDLING_STATES = [
  'requested',
  'performing',
  'completed',
  'bypassed',
] as const satisfies readonly ServiceState[];

export type HandledService = (typeof HANDLED_SERVICES)[number];

export type HandlingState = (typeof HANDLING_STATES)[number];

export type HoldProgress = {
  hold: string;
  unit: string;
  done: number;
  total: number;
  trip: number | null;
  trips: number | null;
};

export type GroundHandlingCounts = {
  passengers: PassengerProgress | null;
  bagsPercent: number | null;
  holds: HoldProgress[];
};

export type GroundHandlingReport = GroundHandlingCounts & {
  service: HandledService;
  state: HandlingState;
};

export const NO_COUNTS: GroundHandlingCounts = {
  passengers: null,
  bagsPercent: null,
  holds: [],
};

export const MAX_LABEL_LENGTH = 32;

export function isHandledService(id: ServiceId): id is HandledService {
  return HANDLED_SERVICES.some((handled) => handled === id);
}

export function isHandlingState(
  state: ServiceState | null,
): state is HandlingState {
  return HANDLING_STATES.some((handled) => handled === state);
}

export function settleHandlingState(
  previous: HandlingState | null,
  seen: HandlingState,
): HandlingState | null {
  if (seen !== 'bypassed') {
    return seen;
  }

  if (previous === null) {
    return null;
  }

  return previous === 'completed' ? 'completed' : 'bypassed';
}

export function countsOf(service: GroundService): GroundHandlingCounts {
  return {
    passengers:
      service.passengers === null
        ? null
        : {
            done: whole(service.passengers.done),
            total: whole(service.passengers.total),
          },
    bagsPercent:
      service.bagsPercent === null
        ? null
        : Math.min(100, whole(service.bagsPercent)),
    holds: service.cargo.flatMap(holdOf),
  };
}

export function sameCounts(
  one: GroundHandlingCounts,
  other: GroundHandlingCounts,
): boolean {
  return isDeepStrictEqual(one, other);
}

function holdOf(hold: CargoHold): HoldProgress[] {
  const name = hold.hold.trim().slice(0, MAX_LABEL_LENGTH);

  if (name === '') {
    return [];
  }

  return [
    {
      hold: name,
      unit: hold.unit.trim().slice(0, MAX_LABEL_LENGTH),
      done: whole(hold.done),
      total: whole(hold.total),
      trip: positive(hold.trip),
      trips: positive(hold.trips),
    },
  ];
}

function whole(value: number): number {
  return Math.max(0, Math.round(value));
}

function positive(value: number | null): number | null {
  if (value === null) {
    return null;
  }

  const rounded = Math.round(value);

  return rounded >= 1 ? rounded : null;
}
