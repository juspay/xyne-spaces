import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  anyTrayOpen,
  subscribeOpenTrays,
  trayOpened,
} from '@/src/features/conversation/model/open-trays';

describe('open trays', () => {
  it('is open from the first tray until the last closes, telling listeners only then', () => {
    let heard = 0;
    const unsubscribe = subscribeOpenTrays(() => {
      heard += 1;
    });
    assert.equal(anyTrayOpen(), false);

    const first = trayOpened();
    const second = trayOpened();
    assert.equal(anyTrayOpen(), true);
    assert.equal(heard, 1);

    first();
    assert.equal(anyTrayOpen(), true);
    assert.equal(heard, 1);

    second();
    assert.equal(anyTrayOpen(), false);
    assert.equal(heard, 2);
    unsubscribe();
  });

  it('counts a release once however often it is called', () => {
    const release = trayOpened();
    release();
    release();
    assert.equal(anyTrayOpen(), false);
    const other = trayOpened();
    assert.equal(anyTrayOpen(), true);
    other();
  });

  it('stops telling a listener once it unsubscribes', () => {
    let heard = 0;
    const unsubscribe = subscribeOpenTrays(() => {
      heard += 1;
    });
    unsubscribe();
    trayOpened()();
    assert.equal(heard, 0);
  });
});
