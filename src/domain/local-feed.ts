import {
  countsOf,
  type GroundHandlingCounts,
  type HandledService,
  type HandlingState,
  isHandledService,
  isHandlingState,
} from './ground-handling';
import type { GroundService } from './ground-services';

export const LOCAL_FEED_VERSION = 1;

export type LocalFeedGsx = 'searching' | 'connected' | 'unsupported';

export type LocalFeedService = GroundHandlingCounts & {
  service: HandledService;
  state: HandlingState;
};

export type LocalFeed = {
  version: number;
  flightId: string | null;
  gsx: LocalFeedGsx;
  services: LocalFeedService[];
};

export function localFeedOf(
  flightId: string | null,
  gsx: LocalFeedGsx,
  services: readonly GroundService[],
): LocalFeed {
  return {
    version: LOCAL_FEED_VERSION,
    flightId,
    gsx,
    services: services.flatMap((service) =>
      isHandledService(service.id) && isHandlingState(service.state)
        ? [{ service: service.id, state: service.state, ...countsOf(service) }]
        : [],
    ),
  };
}
