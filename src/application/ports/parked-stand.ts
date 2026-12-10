import type { ParkedStandReport } from '../../domain/parked-stand';

export interface ParkedStandReporter {
  reportParkedStand(flightId: string, report: ParkedStandReport): Promise<void>;
}
