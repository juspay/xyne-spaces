import { processColor } from 'react-native';
import { setNativeColourSink } from 'uniwind';

import { ENGINE_PROPS, getThemeEngine, type ShadowNodeHandle } from '@/modules/xyne-theme-engine';

/** What `bind` hands back: the view, and which of its props it bound. */
type Binding = { node: ShadowNodeHandle; props: number[] };

const PROP_IDS = new Map<string, number>(ENGINE_PROPS.map((prop, id) => [prop, id]));

type HostInstance = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- React Native's own field.
  __internalInstanceHandle?: { stateNode?: { node?: object } };
  /** An `Svg` element's native view, which its ref doesn't point at. */
  root?: unknown;
};

/** The shadow node behind a host component instance, or an `Svg` element's. */
function shadowNodeOf(instance: unknown): ShadowNodeHandle | null {
  const host = instance as HostInstance | null;
  const node = host?.__internalInstanceHandle?.stateNode?.node;
  if (node !== undefined) return node;
  return host?.root !== undefined && host.root !== instance ? shadowNodeOf(host.root) : null;
}

let installed = false;

/** Whether the native engine keeps theme colours current, so components needn't re-render for them. */
export function hasNativeColours(): boolean {
  return installed;
}

/**
 * Hands Uniwind's theme colours to the native theme engine, so a theme change
 * recolours the app in one native commit instead of re-rendering every
 * component styled from the theme. Where there's no engine (iOS for now) it
 * installs nothing and Uniwind re-renders as before.
 *
 * Call once, before the first render.
 */
export function installNativeColours(): void {
  const engine = getThemeEngine();
  if (engine === null || installed) return;
  installed = true;

  let queued: (number | null | undefined)[] = [];

  setNativeColourSink({
    props: new Set(ENGINE_PROPS),

    bind(host, bindings, stale) {
      const node = shadowNodeOf(host);
      if (node === null) return null;
      const pairs: number[] = [];
      const props: number[] = [];
      for (const [prop, slot] of bindings) {
        const id = PROP_IDS.get(prop);
        if (id === undefined) continue;
        pairs.push(id, slot);
        props.push(id);
      }
      engine.bind(node, pairs, stale);
      return { node, props } satisfies Binding;
    },

    unbind(handle) {
      const { node, props } = handle as Binding;
      engine.unbind(node, props);
    },

    set(slot, value, initial) {
      const colour = value === undefined || value === null ? null : processColor(value as string);
      // A platform colour resolves to an object, which the engine can't show.
      const showable = colour === null || typeof colour === 'number';
      if (initial || !showable) {
        // No view shows it yet, or it can't be shown: written now, nothing to recheck.
        engine.setSlots([slot, showable ? colour : undefined], false);
      } else {
        queued.push(slot, colour);
      }
      return showable;
    },

    flush() {
      if (queued.length > 0) {
        engine.setSlots(queued, true);
        queued = [];
      }
      engine.apply();
    },
  });
}
