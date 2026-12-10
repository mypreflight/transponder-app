import type { GroundService } from './ground-services';
import {
  isReportedState,
  isTurnaroundService,
  MAX_OPERATOR_LENGTH,
  operatorOf,
} from './turnaround-services';

function refueling(operator: string | null): GroundService {
  return {
    id: 'refueling',
    state: 'performing',
    phase: null,
    operator,
    passengers: null,
    bagsPercent: null,
    cargo: [],
    fuel: null,
  };
}

describe('turnaround services', () => {
  it('leaves boarding and deboarding to the ground handling report', () => {
    expect(isTurnaroundService('boarding')).toBe(false);
    expect(isTurnaroundService('deboarding')).toBe(false);
    expect(isTurnaroundService('refueling')).toBe(true);
    expect(isTurnaroundService('pushback')).toBe(true);
  });

  it('reports every state but the one GSX offers a service in', () => {
    expect(isReportedState('requestable')).toBe(false);
    expect(isReportedState('requested')).toBe(true);
    expect(isReportedState('performing')).toBe(true);
    expect(isReportedState('completed')).toBe(true);
    expect(isReportedState('bypassed')).toBe(true);
  });

  it('names the operator GSX names, trimmed', () => {
    expect(operatorOf(refueling('  Total Energies '))).toBe('Total Energies');
  });

  it('names no operator when GSX names none', () => {
    expect(operatorOf(refueling(null))).toBeNull();
    expect(operatorOf(refueling('   '))).toBeNull();
  });

  it('cuts an operator name to the length MyPreflight takes', () => {
    const operator = operatorOf(refueling('A'.repeat(80)));

    expect(operator).toHaveLength(MAX_OPERATOR_LENGTH);
  });
});
