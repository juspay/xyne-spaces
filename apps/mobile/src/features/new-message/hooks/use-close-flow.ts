import { useNavigation } from 'expo-router';
import { Keyboard } from 'react-native';

/** Only what closing the flow needs of the navigator. */
type FlowNavigation = { getParent: () => { goBack: () => void } | undefined };

/**
 * Closes the whole new-message flow, whichever of its screens calls it.
 *
 * The conversation then opens in its place rather than over it, so going
 * back from it lands where the flow was started, not on the flow again.
 */
export function useCloseFlow(): () => void {
  const navigation = useNavigation<FlowNavigation>();
  return () => {
    Keyboard.dismiss();
    navigation.getParent()?.goBack();
  };
}
