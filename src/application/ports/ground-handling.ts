import type { GroundHandlingReport } from '../../domain/ground-handling';

export interface GroundHandlingReporter {
  reportGroundHandling(
    flightId: string,
    report: GroundHandlingReport,
  ): Promise<void>;
}
