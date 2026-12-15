// Exact integer arithmetic helpers. Division is done so the result is exact, never via
// rounding a floating quotient.

export function assertInt(n: number, what = 'value'): number {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a safe integer, got ${n}`);
  return n;
}

/** Mathematical modulo (result has the sign of b). */
export function mod(a: number, b: number): number {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
}

/** floor(a / b) for integers, exact. */
export function idiv(a: number, b: number): number {
  assertInt(a, 'idiv a'); assertInt(b, 'idiv b');
  if (b === 0) throw new RangeError('idiv by zero');
  return (a - mod(a, b)) / b;
}

/** ceil(a / b) for integers, exact. */
export function idivCeil(a: number, b: number): number {
  return -idiv(-a, b);
}

/** "HH:MM" for a minute value; the next day is marked "+1" (1800 -> "06:00+1"). */
export function hhmm(t: number): string {
  const sign = t < 0 ? '-' : '';
  const a = Math.abs(t);
  const day = idiv(a, 1440);
  const m = mod(a, 1440);
  return `${sign}${String(idiv(m, 60)).padStart(2, '0')}:${String(mod(m, 60)).padStart(2, '0')}${day > 0 ? `+${day}` : ''}`;
}
