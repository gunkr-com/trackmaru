// The Vite entry mounts <App/> into #root with the real fetch client (boot starts with GET /api/v1/auth/state).
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

describe('dashboard entry', () => {
  it('mounts the app into #root and starts the auth boot request', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ setup_required: true, authenticated: false }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = '<div id="root"></div>';
    await import('./main.tsx');
    expect(await screen.findByRole('heading', { name: '최초 관리자 만들기' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/state', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  });
});
