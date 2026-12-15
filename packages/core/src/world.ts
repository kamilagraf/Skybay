// Convenience: one seed -> airport + day, with hashes.
import { hashOf } from './canonical.ts';
import { genAirport, type AirportPreset } from './gen/airport.ts';
import { DEFAULT_DAY, genDay } from './gen/day.ts';
import type { Airport, Day, DayParams } from './model.ts';

export interface World { airport: Airport; airportHash: string; day: Day; dayHash: string; }

export function genWorld(seed: string, preset: AirportPreset = 'standard', params: Partial<DayParams> = {}): World {
  const airport = genAirport(seed, preset);
  const airportHash = hashOf(airport);
  const day = genDay(airport, airportHash, seed, { ...DEFAULT_DAY[preset], ...params });
  return { airport, airportHash, day, dayHash: hashOf(day) };
}
