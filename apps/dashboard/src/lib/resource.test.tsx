// useResource: loading → ready | error, retry, and a late response for old inputs never replaces the current one.
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { deferred } from '../test-support/fake-client.ts';
import { useResource } from './resource.ts';

function Probe({ k, load }: { k: string; load: (k: string) => Promise<string> }) {
  const r = useResource(() => load(k), [k]);
  return (
    <p>
      {r.state.kind}:{r.state.kind === 'ready' ? r.state.value : ''}
      <button type="button" onClick={r.reload}>
        reload
      </button>
    </p>
  );
}

describe('useResource', () => {
  it('loading → ready', async () => {
    render(<Probe k="a" load={async (k) => `v-${k}`} />);
    expect(screen.getByText(/loading/)).toBeInTheDocument();
    expect(await screen.findByText('ready:v-a')).toBeInTheDocument();
  });

  it('error → reload → ready', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue('ok');
    render(<Probe k="a" load={load} />);
    expect(await screen.findByText('error:')).toBeInTheDocument();
    await act(async () => screen.getByRole('button').click());
    expect(await screen.findByText('ready:ok')).toBeInTheDocument();
  });

  it('a late response for previous inputs is ignored', async () => {
    const a = deferred<string>();
    const b = deferred<string>();
    const load = (k: string) => (k === 'a' ? a.promise : b.promise);
    const { rerender } = render(<Probe k="a" load={load} />);
    rerender(<Probe k="b" load={load} />);
    await act(async () => b.resolve('B'));
    await act(async () => a.resolve('A'));
    expect(screen.getByText('ready:B')).toBeInTheDocument();
  });
});

describe('useResource reload keeps the previous value as stale while loading', () => {
  function Stale({ load }: { load: () => Promise<string> }) {
    const r = useResource(load, []);
    const shown = r.state.kind === 'ready' ? r.state.value : r.state.kind === 'loading' ? (r.state.stale ?? '') : '';
    return (
      <p>
        {r.state.kind}:{shown}
        <button type="button" onClick={r.reload}>
          reload
        </button>
      </p>
    );
  }

  it('first load has no stale value; a reload shows the last value until the new one arrives', async () => {
    const second = deferred<string>();
    const load = vi.fn().mockResolvedValueOnce('one').mockImplementationOnce(() => second.promise);
    render(<Stale load={load} />);
    expect(screen.getByText('loading:')).toBeInTheDocument();
    await screen.findByText('ready:one');
    await act(async () => screen.getByRole('button').click());
    expect(screen.getByText('loading:one')).toBeInTheDocument();
    await act(async () => second.resolve('two'));
    expect(screen.getByText('ready:two')).toBeInTheDocument();
  });
});
