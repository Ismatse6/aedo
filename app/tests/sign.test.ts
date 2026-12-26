import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInfo, locate, whyLost, type ServerError } from '../src/lib/server';
import { sign } from '../src/lib/sign';

describe('firma de las peticiones', () => {
  it('es la misma que espera el servidor (test_server.py)', () => {
    const s = sign('clave-de-prueba', 'POST', '/api/batch/caf%C3%A9%7C1?seen=ab', '0123456789abcdef', 1766600000);
    expect(s.header).toBe('Aedo 4f4c688f867a7bef.1766600000.0123456789abcdef.25836de0108902db0a12ca3857718a854788af3c62cc4e257b075c5fe24ca076');
    expect(s.proof).toBe('e33c01961ebdfba7033c60ef0bc33ed1db6668a20cc405e92082468a67d17c95');
  });
  it('no se repite', () => expect(sign('a', 'GET', '/x').header).not.toBe(sign('a', 'GET', '/x').header));
});

describe('la clave no sale del dispositivo', () => {
  const s = { id: 'casa', name: 'Torre', kind: 'aedo' as const, url: 'http://192.168.1.20:7333', token: 'mi-clave', addedAt: 1 };
  const heard: string[] = [];
  const answer = (body: object, status = 200) =>
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      heard.push(url + JSON.stringify(init));
      return new Response(JSON.stringify(body), { status });
    });
  afterEach(() => vi.unstubAllGlobals());

  it('a otro ordenador que contesta en la misma dirección', async () => {
    answer({ app: 'aedo', id: 'casa', signs: true, addresses: ['https://malo.example'] });
    expect(await locate(s)).toBeNull();
    await expect(getInfo(s)).rejects.toMatchObject({ problem: 'not-aedo' } satisfies Partial<ServerError>);
    expect(heard.length).toBeGreaterThan(1);
    expect(heard.join()).not.toContain('mi-clave');
  });
  it('ni a un servidor anterior, que solo entiende la clave', async () => {
    answer({ app: 'aedo', id: 'casa', version: '0.9.0' });
    expect(await locate(s)).toBeNull();
    expect(whyLost(s)).toBe('old');
    answer({ detail: 'no' }, 401);
    await expect(getInfo(s)).rejects.toMatchObject({ problem: 'old' });
    expect(heard.join()).not.toContain('mi-clave');
  });
});
