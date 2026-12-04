import { isGlassSupported } from '@/modules/xyne-blur';
import { useSetting } from '@/src/machines/settingsMachine';
import { SUPPORTS_LIQUID_GLASS } from '@/src/utils/platform';

export type VisualEffects = {
  /** Frosted surfaces blur what is behind them; off, they are plain colour. */
  blur: boolean;
  /** Surfaces that can be glass are, where the device draws it (the `xyne-blur` glass). */
  glass: boolean;
  /** The system's own glass, on iOS 26 header buttons. */
  systemGlass: boolean;
};

/** The visual effects the user has left on, from Settings → Power saving. */
export function useVisualEffects(): VisualEffects {
  const blur = useSetting('appearance.blur');
  const liquidGlass = useSetting('appearance.liquidGlass');
  return {
    blur,
    glass: liquidGlass && isGlassSupported,
    systemGlass: liquidGlass && SUPPORTS_LIQUID_GLASS,
  };
}
