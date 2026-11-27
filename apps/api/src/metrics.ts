// Operator metrics (admin-api 운영, P-12): counters labelled only by method, route template and status, exposed
// on a separate port bound to 127.0.0.1. Never peer address, UA, real path, key or site name.
import http from 'node:http';

export interface Metrics {
  observe(method: string, route: string, status: number): void;
  render(): string;
}

const ROUTE = /^\/[A-Za-z0-9_:/*.-]{0,120}$/;
const METHOD = /^[A-Z]{3,7}$/;

export function createMetrics(): Metrics {
  const counts = new Map<string, number>();
  return {
    observe(method, route, status) {
      // Route templates only: a segment that is all digits/dots/hex-colons (ids, IPs) means a raw path leaked in.
      const segs = route.split('/').filter(Boolean);
      const raw = segs.some((s) => /^[0-9.]+$/.test(s) || /^[0-9a-f]*:[0-9a-f:]*$/i.test(s) || /\d{1,3}(\.\d{1,3}){3}/.test(s));
      const r = ROUTE.test(route) && !raw ? route : 'other';
      const key = `method="${METHOD.test(method) ? method : 'OTHER'}",route="${r}",status="${Number.isInteger(status) ? status : 0}"`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    render() {
      const lines = ['# HELP trackmaru_http_requests_total HTTP requests by method, route template and status.', '# TYPE trackmaru_http_requests_total counter'];
      for (const [k, v] of [...counts].sort()) lines.push(`trackmaru_http_requests_total{${k}} ${v}`);
      return `${lines.join('\n')}\n`;
    },
  };
}

export function startMetricsServer(m: Metrics, port: number): Promise<http.Server> {
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
      res.end(m.render());
    } else {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject); // e.g. EADDRINUSE: reject instead of hanging the start
    srv.listen(port, '127.0.0.1', () => {
      srv.off('error', reject);
      resolve(srv);
    });
  });
}
