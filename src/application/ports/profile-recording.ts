import type { ProfileChunk } from '../../domain/profile-recording';

export type ProfileChunkReport = ProfileChunk & {
  transponderVersion: string;
  simulator: string;
};

export interface ProfileRecordingReporter {
  reportProfileChunk(
    flightId: string,
    report: ProfileChunkReport,
  ): Promise<void>;
}
