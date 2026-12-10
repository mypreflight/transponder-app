import type { GroundService, ServiceId, ServiceState } from './ground-services';

export const MAX_OPERATOR_LENGTH = 64;

export type TurnaroundServiceId = Exclude<ServiceId, 'boarding' | 'deboarding'>;

export type TurnaroundServiceState = Exclude<ServiceState, 'requestable'>;

export type TurnaroundServiceReport = {
  service: TurnaroundServiceId;
  state: TurnaroundServiceState;
  operator: string | null;
};

export function isTurnaroundService(id: ServiceId): id is TurnaroundServiceId {
  return id !== 'boarding' && id !== 'deboarding';
}

export function isReportedState(
  state: ServiceState,
): state is TurnaroundServiceState {
  return state !== 'requestable';
}

export function operatorOf(service: GroundService): string | null {
  const operator = service.operator?.trim() ?? '';

  return operator === '' ? null : operator.slice(0, MAX_OPERATOR_LENGTH).trim();
}
