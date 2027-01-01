import { expect, test } from 'vitest';
import { forecast } from '../src/lib/plan';
import type { Plan } from '../src/lib/server';

const way = (how: 'turn' | 'wait' | 'small' | null, pace: number) => ({ how, name: '', mb: 1, pace, sure: true });
const plan = (o: Partial<Plan>): Plan => ({ fits: false, loaded: false, why: 'voice', total_mb: 8, used_mb: 4, ways: [way('turn', 2), way('wait', 2)], ahead: 10, paused: false, ...o });

test('sin elegir, lo que menos molesta', () => {
  expect(forecast(plan({})).how).toBe('turn');
  expect(forecast(plan({ why: 'others' })).how).toBe('wait');
  expect(forecast(plan({ ways: [way('turn', 2), way('wait', 2), way('small', 5)] })).how).toBe('small');
  // If it fits there is nothing to choose, whatever was chosen another day.
  expect(forecast(plan({ fits: true, why: null, ways: [way(null, 2)] }), 'wait').how).toBeUndefined();
  expect(forecast(plan({}), 'small').how).toBe('turn');
  expect(forecast(plan({}), 'wait').how).toBe('wait');
});

test('el tiempo cuenta lo que va antes, y el modelo que lo hace', () => {
  const f = forecast(plan({ ways: [way('turn', 2), way('wait', 2), way('small', 5)] }));
  expect(f.time(100)).toBe(30);
  expect(f.time(100, 'turn')).toBe(60);
});
