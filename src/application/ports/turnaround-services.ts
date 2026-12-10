import type { TurnaroundServiceReport } from '../../domain/turnaround-services';

export interface TurnaroundServiceReporter {
  reportTurnaroundService(
    flightId: string,
    report: TurnaroundServiceReport,
  ): Promise<void>;
}
