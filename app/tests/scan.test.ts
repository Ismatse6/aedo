import { expect, test } from 'vitest';
import { spaced } from '../src/lib/scan';

test('devuelve el espacio que el lector pierde tras un signo', () => {
  expect(spaced('Última modificación:20 de mayo')).toBe('Última modificación: 20 de mayo');
  expect(spaced('cartas,libros;todo')).toBe('cartas, libros; todo');
  expect(spaced('A las 12:30, por 3,5 euros')).toBe('A las 12:30, por 3,5 euros');
  expect(spaced('ver https://a.es/x:y,z')).toBe('ver https://a.es/x:y,z');
});
