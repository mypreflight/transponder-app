import type { GroundHandlingStatus } from './ground-services';

export type SimulatorLink = 'connected' | 'disconnected';

export type GsxLink = GroundHandlingStatus | 'off';

export type TransponderStatusReport = {
  simulator: SimulatorLink;
  gsx: GsxLink;
  localFeedPort?: number;
};

export interface TransponderStatusReporter {
  reportTransponderStatus(
    flightId: string,
    report: TransponderStatusReport,
  ): Promise<void>;
}
