import boarding from '../infrastructure/gsx/fixtures/services-boarding.json';
import { readServices } from '../infrastructure/gsx/services.reader';
import { LOCAL_FEED_VERSION, localFeedOf } from './local-feed';

const FLIGHT_ID = 'b3899775-278e-4496-add1-21385a13d93e';

describe('the live feed for the browser', () => {
  it('says which flight it is on and carries the boarding counts as GSX publishes them', () => {
    expect(
      localFeedOf(FLIGHT_ID, 'connected', readServices(boarding.value)),
    ).toEqual({
      version: LOCAL_FEED_VERSION,
      flightId: FLIGHT_ID,
      gsx: 'connected',
      services: [
        {
          service: 'boarding',
          state: 'performing',
          passengers: { done: 1, total: 1 },
          bagsPercent: 100,
          holds: [
            {
              hold: 'front',
              unit: 'ULDs',
              done: 16,
              total: 20,
              trip: 5,
              trips: 5,
            },
            {
              hold: 'rear',
              unit: 'ULDs',
              done: 16,
              total: 16,
              trip: 4,
              trips: 4,
            },
          ],
        },
      ],
    });
  });

  it('carries no service GSX only offers', () => {
    const feed = localFeedOf(null, 'searching', readServices(boarding.value));

    expect(feed.services.map(({ service }) => service)).toEqual(['boarding']);
  });

  it('carries nothing while GSX is not found', () => {
    expect(localFeedOf(FLIGHT_ID, 'searching', [])).toEqual({
      version: LOCAL_FEED_VERSION,
      flightId: FLIGHT_ID,
      gsx: 'searching',
      services: [],
    });
  });
});
