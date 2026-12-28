// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findThreadMessageElement,
  registerThreadMessageReveal,
  revealThreadMessage,
  threadMessageElementId,
} from './threadMessageReveal';

const CONVERSATION = 'conv-1';

let frames: FrameRequestCallback[] = [];
let now = 0;

const runFrame = (advanceMs = 16): void => {
  now += advanceMs;
  const pending = frames;
  frames = [];
  pending.forEach(callback => callback(now));
};

const mountMessage = (messageId: string, top = 0): HTMLElement => {
  const element = document.createElement('div');
  element.id = threadMessageElementId(CONVERSATION, messageId);
  element.getBoundingClientRect = (): DOMRect => ({ top }) as DOMRect;
  document.body.appendChild(element);
  return element;
};

beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', (): void => {
    frames = [];
  });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('revealThreadMessage', () => {
  it('reports false when no open thread list knows the conversation', () => {
    expect(revealThreadMessage(CONVERSATION, 'msg-1')).toBe(false);
  });

  it('asks every open list of the conversation, and stops once they unregister', () => {
    const first = vi.fn(() => false);
    const second = vi.fn(() => true);
    const unregisterFirst = registerThreadMessageReveal(CONVERSATION, first);
    const unregisterSecond = registerThreadMessageReveal(CONVERSATION, second);

    expect(revealThreadMessage(CONVERSATION, 'msg-1', 'start')).toBe(true);
    expect(first).toHaveBeenCalledWith('msg-1', 'start');
    expect(second).toHaveBeenCalledWith('msg-1', 'start');

    unregisterFirst();
    unregisterSecond();
    expect(revealThreadMessage(CONVERSATION, 'msg-1')).toBe(false);
  });
});

describe('findThreadMessageElement', () => {
  it('hands back a message already on screen without scrolling the list', () => {
    const reveal = vi.fn(() => true);
    const unregister = registerThreadMessageReveal(CONVERSATION, reveal);
    const element = mountMessage('msg-1');
    const onFound = vi.fn();

    findThreadMessageElement(CONVERSATION, 'msg-1', onFound);

    expect(onFound).toHaveBeenCalledWith(element);
    expect(reveal).not.toHaveBeenCalled();
    unregister();
  });

  it('scrolls an off-screen message into the list and waits until it stops moving', () => {
    let element: HTMLElement | null = null;
    const reveal = vi.fn(() => {
      element = mountMessage('msg-9', 400);
      return true;
    });
    const unregister = registerThreadMessageReveal(CONVERSATION, reveal);
    const onFound = vi.fn();

    findThreadMessageElement(CONVERSATION, 'msg-9', onFound);
    expect(reveal).toHaveBeenCalledWith('msg-9', 'center');
    expect(onFound).not.toHaveBeenCalled();

    runFrame();
    element!.getBoundingClientRect = (): DOMRect => ({ top: 320 }) as DOMRect;
    runFrame();
    runFrame();
    expect(onFound).not.toHaveBeenCalled();

    runFrame();
    expect(onFound).toHaveBeenCalledWith(element);
    unregister();
  });

  it('gives up quietly when the message never appears', () => {
    const unregister = registerThreadMessageReveal(CONVERSATION, () => false);
    const onFound = vi.fn();

    findThreadMessageElement(CONVERSATION, 'missing', onFound);
    runFrame(3000);

    expect(onFound).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
    unregister();
  });

  it('stops looking once cancelled', () => {
    const unregister = registerThreadMessageReveal(CONVERSATION, () => false);
    const onFound = vi.fn();

    const cancel = findThreadMessageElement(CONVERSATION, 'msg-2', onFound);
    cancel();
    mountMessage('msg-2');
    runFrame();

    expect(onFound).not.toHaveBeenCalled();
    unregister();
  });
});
