// End-to-end: the real CLI in a subprocess.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'skybay-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const main = join(import.meta.dirname, '../src/main.ts');
const run = (db: string, ...args: string[]): { out: string; code: number } => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, ...args, '--db', join(dir, db)], { encoding: 'utf8' });
  return { out: r.stdout + r.stderr, code: r.status ?? -1 };
};

describe('skybay CLI', () => {
  it('gen is byte-identical across separate processes and databases', () => {
    const a = run('a.db', 'gen', '--seed', '9'), b = run('b.db', 'gen', '--seed', '9');
    expect(a.code).toBe(0);
    expect(a.out).toBe(b.out);
    expect(a.out).toMatch(/day {5}[0-9a-f]{64}/);
  });

  it('disrupt -> witness -> check is VALID; a perturbed plan is INVALID with exit code 1', () => {
    expect(run('c.db', 'gen', '--seed', '3').code).toBe(0);
    const d = run('c.db', 'disrupt', '--day', 'day:standard:3', '--seed', '1');
    expect(d.code).toBe(0);
    const scn = /scenario ([0-9a-f]{64})/.exec(d.out)![1]!;
    expect(run('c.db', 'fixture', 'witness', '--day', 'day:standard:3', '--scenario', scn, '--name', 'w').code).toBe(0);
    const ok = run('c.db', 'check', '--plan', 'w');
    expect(ok.out).toContain('VALID: 0 violations');
    expect(ok.code).toBe(0);
    expect(run('c.db', 'fixture', 'random', '--day', 'day:standard:3', '--scenario', scn, '--from', 'w', '--seed', 'z', '--perturb', '30', '--name', 'bad').code).toBe(0);
    const bad = run('c.db', 'check', '--plan', 'bad');
    expect(bad.out).toMatch(/INVALID: \d+ violations/);
    expect(bad.code).toBe(1);
  });

  it('reports usage errors with exit code 2', () => {
    expect(run('d.db', 'check', '--plan', 'nothing').code).toBe(2);
  });
});
