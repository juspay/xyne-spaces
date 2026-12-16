import { Alert } from 'react-native';

import { haptics } from '@/src/utils/haptics';

/** The server turned a reaction away; its rows are already put back. */
export const reactFailed = (): void => {
  void haptics.error();
  Alert.alert('Failed to react to message', 'Please try again.');
};
