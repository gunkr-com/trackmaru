// O-METRICS-01 (admin-api 운영, P-12): Prometheus text with route-template/status labels only, served on a
// separate loopback-only port.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createMetrics, startMetricsServer } from './metrics.ts';

describe('metrics', () => {
  it('counts by method, route template and status; renders Prometheus text', () => {
    const m = createMetrics();
    m.observe('POST', '/api/v1/collect', 202);
    m.observe('POST', '/api/v1/collect', 202);
    m.observe('GET', '/api/v1/sites/:id/overview', 200);
    const text = m.render();
    expect(text).toContain('# TYPE trackmaru_http_requests_total counter');
    expect(text).toContain('trackmaru_http_requests_total{method="POST",route="/api/v1/collect",status="202"} 2');
    expect(text).toContain('route="/api/v1/sites/:id/overview"');
  });
  it('drops label values that are not route templates (no raw paths, no IPs)', () => {
    const m = createMetrics();
    m.observe('GET', '/u/203.0.113.7', 404);
    m.observe('GET', '/x"\n', 404);
    expect(m.render()).not.toMatch(/203\.0\.113\.7|x"/);
    expect(m.render()).toContain('route="other"');
  });
  it('the metrics server binds 127.0.0.1 only', async () => {
    const m = createMetrics();
    const srv = await startMetricsServer(m, 0);
    try {
      const addr = srv.address() as AddressInfo;
      expect(addr.address).toBe('127.0.0.1');
      const body = await new Promise<string>((resolve) =>
        http.get({ host: '127.0.0.1', port: addr.port, path: '/metrics' }, (r) => {
          let t = '';
          r.on('data', (d) => (t += d));
          r.on('end', () => resolve(t));
        }),
      );
      expect(body).toContain('trackmaru_http_requests_total');
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});
