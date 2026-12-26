// Cloudflare siempre envía los archivos enteros. Para saltar a una palabra, el navegador pide un trozo del audio.
export default {
  async fetch(request, env) {
    const whole = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers: without(request.headers, 'range') }));
    if (whole.status !== 200) return whole;
    const headers = new Headers(whole.headers);
    headers.set('Accept-Ranges', 'bytes');
    const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '') ?? [];
    if (request.method !== 'GET' || !(from || to)) return new Response(whole.body, { headers });
    const data = await whole.arrayBuffer();
    // «bytes=-500» son los últimos 500.
    const start = from ? Number(from) : Math.max(0, data.byteLength - Number(to));
    const end = from && to ? Math.min(Number(to), data.byteLength - 1) : data.byteLength - 1;
    headers.delete('Content-Length');
    if (start > end) {
      headers.set('Content-Range', `bytes */${data.byteLength}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${data.byteLength}`);
    return new Response(data.slice(start, end + 1), { status: 206, headers });
  },
};

function without(headers, name) {
  const h = new Headers(headers);
  h.delete(name);
  return h;
}
