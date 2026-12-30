import { describe, expect, it } from 'vitest';
import {
  canvasIdOfCard,
  diagramCardKey,
  getPanelCard,
  openCanvasInThreadPanel,
  openCardInThreadPanel,
  registerPanelCardOpener,
} from './threadPanelCards';

const card = (key: string) => ({ key, kind: 'code' as const, title: 'Code', render: () => null });

describe('threadPanelCards', () => {
  it('says no and keeps nothing when no panel takes the card', () => {
    expect(openCardInThreadPanel('t1', card('a'))).toBe(false);
    expect(getPanelCard('a')).toBeUndefined();
  });

  it('hands the card to a panel for its thread and keeps it to show', () => {
    const seen: string[] = [];
    const stop = registerPanelCardOpener((conversationId, ref) => {
      seen.push(`${conversationId}:${ref.key}`);
      return conversationId === 't1';
    });
    expect(openCardInThreadPanel('t2', card('b'))).toBe(false);
    expect(getPanelCard('b')).toBeUndefined();
    expect(openCardInThreadPanel('t1', card('c'))).toBe(true);
    expect(getPanelCard('c')?.title).toBe('Code');
    expect(seen).toEqual(['t2:b', 't1:c']);
    stop();
    expect(openCardInThreadPanel('t1', card('d'))).toBe(false);
  });

  it('asks the newest panel first', () => {
    const order: string[] = [];
    const stopOld = registerPanelCardOpener(() => {
      order.push('old');
      return true;
    });
    const stopNew = registerPanelCardOpener(() => {
      order.push('new');
      return true;
    });
    openCardInThreadPanel('t1', card('e'));
    expect(order).toEqual(['new']);
    stopNew();
    stopOld();
  });

  it('offers a canvas by id and refuses ids that are not plain', () => {
    const offered: string[] = [];
    const stop = registerPanelCardOpener((_, ref) => {
      offered.push(ref.key);
      return true;
    });
    expect(openCanvasInThreadPanel('t1', 'dz8sxzeqtvjz2h2qdjwu9s7j', ' ')).toBe(true);
    expect(openCanvasInThreadPanel('t1', '../../etc', 'x')).toBe(false);
    expect(offered).toEqual(['canvas:dz8sxzeqtvjz2h2qdjwu9s7j']);
    expect(
      canvasIdOfCard({ key: 'canvas:dz8sxzeqtvjz2h2qdjwu9s7j', kind: 'canvas', title: 'Canvas' }),
    ).toBe('dz8sxzeqtvjz2h2qdjwu9s7j');
    expect(canvasIdOfCard({ key: 'canvas:abc12345', kind: 'code', title: 'x' })).toBeNull();
    stop();
  });

  it('gives each diagram in a message its own stable key', () => {
    expect(diagramCardKey('m1', 'graph TD; A-->B')).toBe(diagramCardKey('m1', 'graph TD; A-->B'));
    expect(diagramCardKey('m1', 'graph TD; A-->B')).not.toBe(
      diagramCardKey('m1', 'graph TD; A-->C'),
    );
    expect(diagramCardKey('m1', 'x')).not.toBe(diagramCardKey('m2', 'x'));
  });
});
