import type {
  CargoHold,
  GroundService,
  PassengerProgress,
  ServiceId,
  ServiceState,
} from './ground-services';

export type HandledService = 'boarding' | 'deboarding';

export type HandlingState =
  | 'requested'
  | 'performing'
  | 'completed'
  | 'bypassed';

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

const HANDLING_STATES: Partial<Record<ServiceState, HandlingState>> = {
  requested: 'requested',
  performing: 'performing',
  completed: 'completed',
  bypassed: 'bypassed',
};

export function isHandledService(id: ServiceId): id is HandledService {
  return id === 'boarding' || id === 'deboarding';
}

export function handlingStateOf(
  state: ServiceState | null,
): HandlingState | null {
  return state === null ? null : (HANDLING_STATES[state] ?? null);
}

export function isFinished(state: HandlingState): boolean {
  return state === 'completed' || state === 'bypassed';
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

export function rememberCounts(
  remembered: GroundHandlingCounts,
  seen: GroundHandlingCounts,
): GroundHandlingCounts {
  return {
    passengers: seen.passengers ?? remembered.passengers,
    bagsPercent: seen.bagsPercent ?? remembered.bagsPercent,
    holds: seen.holds.length > 0 ? seen.holds : remembered.holds,
  };
}

export function sameCounts(
  one: GroundHandlingCounts,
  other: GroundHandlingCounts,
): boolean {
  return JSON.stringify(one) === JSON.stringify(other);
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
