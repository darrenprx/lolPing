import { describe, expect, it } from 'vitest';
import { SERVE_BUDGET_BYTES, SERVE_WINDOW_MS, ServeGate } from '../../src/main/animServeGate';

const A = '10.0.0.1';
const B = '10.0.0.2';
const MB = 1024 * 1024;

describe('ServeGate', () => {
  it('allows two connections per address and four in total', () => {
    const gate = new ServeGate(() => 0);
    expect([gate.open('10.0.0.1'), gate.open('10.0.0.1'), gate.open('10.0.0.1')]).toEqual([true, true, false]);
    expect([gate.open('10.0.0.2'), gate.open('10.0.0.2')]).toEqual([true, true]);
    expect(gate.open('10.0.0.3')).toBe(false);
    gate.close('10.0.0.1');
    expect(gate.open('10.0.0.3')).toBe(true);
    expect(gate.open('10.0.0.1')).toBe(false);
  });

  it('frees a slot once per close, and ignores a close for an address with nothing open', () => {
    const gate = new ServeGate(() => 0);
    gate.close('10.0.0.9');
    expect([gate.open('10.0.0.1'), gate.open('10.0.0.1')]).toEqual([true, true]);
    gate.close('10.0.0.1');
    gate.close('10.0.0.1');
    gate.close('10.0.0.1');
    expect([gate.open('10.0.0.1'), gate.open('10.0.0.1'), gate.open('10.0.0.1')]).toEqual([true, true, false]);
    expect([gate.open('10.0.0.2'), gate.open('10.0.0.2'), gate.open('10.0.0.3')]).toEqual([true, true, false]);
  });

  it('refuses an address over 50 MB in 10 minutes until the window frees up', () => {
    let t = 1_000_000;
    const gate = new ServeGate(() => t);
    for (let i = 0; i < 49; i++) expect(gate.spend(A, MB)).toBe(true);
    t += SERVE_WINDOW_MS / 2;
    expect(gate.overBudget(A)).toBe(false);
    expect(gate.spend(A, MB)).toBe(true); // the 50th MB, half a window later
    expect(gate.overBudget(A)).toBe(true);
    expect(gate.spend(A, 1)).toBe(false);
    expect(gate.overBudget(B)).toBe(false);
    expect(gate.spend(B, MB)).toBe(true);
    t += SERVE_WINDOW_MS / 2 - 1;
    expect(gate.overBudget(A)).toBe(true);
    t += 1; // the first 49 MB are now a full window old
    expect(gate.overBudget(A)).toBe(false);
    expect(gate.spend(A, MB)).toBe(true);
  });

  it('lets the last spend under the budget through, then refuses without counting the refusal', () => {
    let t = 0;
    const gate = new ServeGate(() => t);
    expect(gate.spend(A, SERVE_BUDGET_BYTES - 1)).toBe(true);
    expect(gate.spend(A, 60 * 1024)).toBe(true);
    expect(gate.spend(A, 60 * 1024)).toBe(false);
    t += SERVE_WINDOW_MS;
    expect(gate.overBudget(A)).toBe(false);
  });

  it('reserves a whole original only when all of it fits, and records nothing when it does not', () => {
    let t = 0;
    const gate = new ServeGate(() => t);
    expect(gate.spend(A, 40 * MB)).toBe(true);
    expect(gate.reserve(A, 5 * MB)).toBe(true); // 45 MB
    expect(gate.reserve(A, 5 * MB)).toBe(true); // exactly 50 MB
    expect(gate.reserve(A, 1)).toBe(false);
    expect(gate.reserve(B, 5 * MB)).toBe(true);
    t += SERVE_WINDOW_MS;
    expect(gate.reserve(A, 5 * MB)).toBe(true);
  });

  it('refuses a reservation that would cross the budget even while the address is under it', () => {
    const gate = new ServeGate(() => 0);
    expect(gate.spend(A, 48 * MB)).toBe(true);
    expect(gate.reserve(A, 5 * MB)).toBe(false);
    expect(gate.overBudget(A)).toBe(false); // the refusal took nothing, so a smaller original still fits
    expect(gate.reserve(A, 2 * MB)).toBe(true);
  });

  it('takes a smaller budget for tests', () => {
    const gate = new ServeGate(() => 0, 100);
    expect(gate.spend(A, 99)).toBe(true);
    expect(gate.overBudget(A)).toBe(false);
    expect(gate.spend(A, 1)).toBe(true);
    expect(gate.overBudget(A)).toBe(true);
  });
});
