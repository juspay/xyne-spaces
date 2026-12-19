import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { SandboxEnvironmentRequestDetail } from '@/services/claw/sandboxEnvironmentRequestsService';
import { sandboxApproveStep, shownDetail, type ShownSandboxRequest } from '../sandboxApproval';

const detail = (id: string, kind = 'environment', name = 'acme-web') =>
  ({ id, kind, name, requestedByYou: false }) as unknown as SandboxEnvironmentRequestDetail;
const request = { id: 'r1', requestedByYou: false };

describe('Approve on a sandbox request', () => {
  it('only opens a closed row, for every kind, also with a copy of an earlier opening at hand', () => {
    for (const kind of ['environment', 'profile-edit', 'org-token']) {
      for (const shown of [null, detail('r1', kind)]) {
        expect(sandboxApproveStep(request, false, shown), kind).toEqual({ step: 'open' });
      }
    }
  });

  it('approves the open row as it is drawn, for every kind', () => {
    for (const kind of ['environment', 'profile-edit', 'org-token']) {
      const shown = detail('r1', kind);
      const next = sandboxApproveStep(request, true, shown);
      expect(next, kind).toEqual({ step: 'approve', shown });
      expect(next.step === 'approve' && next.shown, kind).toBe(shown);
    }
  });

  it('waits while the open row has nothing drawn, or what is drawn is another request', () => {
    expect(sandboxApproveStep(request, true, null)).toEqual({ step: 'wait' });
    expect(sandboxApproveStep(request, true, detail('r2'))).toEqual({ step: 'wait' });
  });

  it("is never for one's own request, open or closed", () => {
    for (const isOpen of [true, false]) {
      expect(sandboxApproveStep({ id: 'r1', requestedByYou: true }, isOpen, detail('r1'))).toEqual({
        step: 'not-theirs',
      });
    }
  });

  it('takes nothing as drawn while the details are read, first or again, and nothing when that failed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let answer: () => Promise<SandboxEnvironmentRequestDetail> = () =>
      Promise.resolve(detail('r1'));
    const seen: ShownSandboxRequest[] = [];
    const open = (): { close: () => void; result: () => ShownSandboxRequest } => {
      const observer = new QueryObserver(client, { queryKey: ['r1'], queryFn: () => answer() });
      const close = observer.subscribe(result => seen.push(shownDetail(result)));
      return { close, result: () => shownDetail(observer.getCurrentResult()) };
    };

    const first = open();
    expect(first.result()).toBeNull();
    await client.refetchQueries({ queryKey: ['r1'] });
    expect(first.result()).toEqual(detail('r1'));
    first.close();

    // opened again after it changed: the earlier copy is in the cache and is never what an approval is for
    answer = () => Promise.resolve(detail('r1', 'environment', 'changed'));
    seen.length = 0;
    const second = open();
    expect([client.getQueryData(['r1']), second.result()]).toEqual([detail('r1'), null]);
    await client.refetchQueries({ queryKey: ['r1'] });
    expect(second.result()?.name).toBe('changed');
    expect(seen.filter(Boolean).map(shown => shown?.name)).not.toContain('acme-web');

    answer = () => Promise.reject(new Error('TEST ONLY'));
    await client.refetchQueries({ queryKey: ['r1'] });
    expect([client.getQueryData(['r1']) !== undefined, second.result()]).toEqual([true, null]);
    second.close();
  });
});
