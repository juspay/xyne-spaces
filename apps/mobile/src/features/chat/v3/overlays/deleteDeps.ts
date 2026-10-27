import { Alert } from 'react-native';

import { haptics } from '@/src/utils/haptics';
import type { OnActionDeps } from './onAction';

/** Delete confirmation and feedback with v2's warning, success and error haptics. */
export const deleteDeps = (
  onOpenChange: (open: boolean) => void,
): Pick<OnActionDeps, 'confirmDelete' | 'fail' | 'deleteSent' | 'deleteFailed'> => ({
  confirmDelete: (onConfirm: () => void): void => {
    void haptics.warning();
    Alert.alert('Delete message?', 'This action cannot be undone.', [
      { text: 'Cancel', style: 'cancel', onPress: (): void => onOpenChange(false) },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: (): void => {
          onOpenChange(false);
          onConfirm();
        },
      },
    ]);
  },
  deleteSent: (): void => {
    void haptics.success();
  },
  deleteFailed: (): void => {
    void haptics.error();
    Alert.alert('Failed to delete message', 'Please try again.');
  },
  fail: (title: string, message: string): void => {
    Alert.alert(title, message);
  },
});
