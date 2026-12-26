import { expect, it } from 'vitest';
import { toast, toasts } from '../src/lib/library';

it('un aviso repetido sustituye al anterior, y nunca hay más de tres', () => {
  toast('Hay una versión nueva');
  toast('Guardado');
  toast('Hay una versión nueva');
  expect(toasts.get().list.map((x) => x.text)).toEqual(['Guardado', 'Hay una versión nueva']);
  for (const x of ['a', 'b', 'c', 'd']) toast(x);
  expect(toasts.get().list.map((x) => x.text)).toEqual(['b', 'c', 'd']);
});
