import type { SimSample } from './sim-sample';

export const MAX_PARKING_LENGTH = 128;

export const MAX_GATE_PROPERTIES = 32;

export const MAX_GATE_PROPERTY_LENGTH = 64;

export const STATIONARY_BELOW_KNOTS = 1;

const ICAO_CODE = /^[A-Za-z0-9]{4}$/;

export type StandPosition = {
  latitude: number;
  longitude: number;
};

export type ParkedStand = {
  airport: string;
  parking: string;
  gateProperties: string[];
};

export type ParkedStandReport = ParkedStand & {
  position: StandPosition | null;
};

export function parkedStandOf(
  airport: string | null,
  parking: string | null,
  gateProperties: readonly string[],
): ParkedStand | null {
  const icao = airport?.trim() ?? '';
  const name = parking?.trim() ?? '';

  if (
    !ICAO_CODE.test(icao) ||
    name === '' ||
    name.length > MAX_PARKING_LENGTH
  ) {
    return null;
  }

  return {
    airport: icao,
    parking: name,
    gateProperties: gatePropertiesOf(gateProperties),
  };
}

export function gatePropertiesOf(published: readonly string[]): string[] {
  return published
    .map((property) => property.trim())
    .filter(
      (property) =>
        property !== '' && property.length <= MAX_GATE_PROPERTY_LENGTH,
    )
    .slice(0, MAX_GATE_PROPERTIES);
}

export function standPositionOf(
  sample: SimSample | null,
  notBefore: number,
): StandPosition | null {
  if (
    sample === null ||
    sample.sampledAt.getTime() < notBefore ||
    !sample.isOnGround ||
    !(Math.abs(sample.groundSpeed) < STATIONARY_BELOW_KNOTS) ||
    !Number.isFinite(sample.latitude) ||
    !Number.isFinite(sample.longitude)
  ) {
    return null;
  }

  return { latitude: sample.latitude, longitude: sample.longitude };
}
