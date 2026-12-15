// A tiny hand-built airport and day for hand-computed tests. Every number is chosen so results
// can be verified on paper.
import type { Airport, Day, Flight, Plan } from '@skybay/core';

export const tinyAirport = (): Airport => ({
  schema: 1,
  id: 'tiny',
  aircraftTypes: [
    { code: 'A320', size: 2, seats: 180, minTurnMin: 40, arrSvcMin: 20, depSvcMin: 25, crewSkill: 'NARROW' },
    { code: 'B788', size: 3, seats: 250, minTurnMin: 75, arrSvcMin: 30, depSvcMin: 45, crewSkill: 'WIDE' },
  ],
  // index: 0 A01, 1 A02, 2 A03, 3 OVF, 4 R01
  gates: [
    { id: 'A01', kind: 'CONTACT', maxSize: 2, zones: ['DOM'], terminal: 'T1', pier: 'A', x: 0, y: 0, walkMin: 5 },
    { id: 'A02', kind: 'CONTACT', maxSize: 3, zones: ['DOM', 'INTL'], terminal: 'T1', pier: 'A', x: 0, y: 60, walkMin: 8 },
    { id: 'A03', kind: 'CONTACT', maxSize: 2, zones: ['DOM'], terminal: 'T1', pier: 'A', x: 0, y: 120, walkMin: 9 },
    { id: 'OVF', kind: 'OVERFLOW', maxSize: 4, zones: ['DOM', 'INTL'], terminal: 'T1', pier: 'X', x: 900, y: 900, walkMin: 6 },
    { id: 'R01', kind: 'REMOTE', maxSize: 3, zones: ['DOM', 'INTL'], terminal: 'T1', pier: 'R', x: 500, y: 500, walkMin: 4 },
  ],
  // a wide-body on A02 limits A03 to regional (size 1)
  adjacency: [{ a: 'A02', b: 'A03', ifAtLeast: 3, thenAtMost: 1 }],
  gateBufferMin: 10,
  paxWalk: [
    [0, 3, 4, 40, 21],
    [3, 0, 3, 43, 24],
    [4, 3, 0, 44, 25],
    [40, 43, 44, 0, 50],
    [21, 24, 25, 50, 0],
  ],
  crewTravel: [
    [0, 2, 2, 8, 5],
    [2, 0, 2, 8, 5],
    [2, 2, 0, 8, 5],
    [8, 8, 8, 0, 8],
    [5, 5, 5, 8, 0],
  ],
  crewDepot: [3, 3, 3, 9, 6],
  mctMin: 25,
  remoteBusMin: 12,
});

export const f = (id: string, arr: number, dep: number, pax: number, type = 'A320', zone: 'DOM' | 'INTL' = 'DOM'): Flight =>
  ({ id, arrNo: `SB${id}`, depNo: `SB${id}X`, arr, dep, type, zone, pax });

export const tinyDay = (flights: Flight[], connections: Day['connections'] = []): Day => ({
  schema: 1,
  airportHash: 'tiny',
  seed: 'tiny',
  params: { flights: flights.length, crews: 2 },
  flights,
  connections,
  crews: [
    { id: 'C1', kind: 'ROSTER', shiftStart: 360, shiftEnd: 900, skills: ['NARROW', 'REMOTE'] },
    { id: 'C2', kind: 'ROSTER', shiftStart: 360, shiftEnd: 900, skills: ['NARROW', 'REMOTE', 'WIDE'] },
    { id: 'C3', kind: 'ROSTER', shiftStart: 360, shiftEnd: 900, skills: ['NARROW', 'REMOTE'] },
    { id: 'C4', kind: 'ROSTER', shiftStart: 360, shiftEnd: 900, skills: ['NARROW', 'REMOTE'] },
    { id: 'STANDBY', kind: 'STANDBY', shiftStart: 0, shiftEnd: 2880, skills: ['NARROW', 'REMOTE', 'SUPER', 'WIDE'] },
  ],
});

export const plan = (gates: [string, string][], crews: [string, string][]): Plan =>
  ({ schema: 1, dayHash: 'tiny', scenarioHash: null, asOf: null, gates, crews });
