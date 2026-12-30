import { Alert } from 'react-native';

/**
 * A reply sent "as is" must have been seen whole. When the card or dock cut it off, it is shown in
 * full first and sent only on "Send". Dismissing is a no.
 */
export function confirmFullReply(text: string): Promise<boolean> {
  return new Promise(resolve => {
    Alert.alert(
      'Send this reply?',
      text,
      [
        { text: 'Cancel', style: 'cancel', onPress: (): void => resolve(false) },
        { text: 'Send', onPress: (): void => resolve(true) },
      ],
      { cancelable: true, onDismiss: (): void => resolve(false) },
    );
  });
}
