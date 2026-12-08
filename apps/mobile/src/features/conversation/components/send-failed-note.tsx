import { memo, type ReactElement } from 'react';
import { Text } from 'react-native';

type SendFailedNoteProps = {
  /** Space above, so it sits like the row's other extras. */
  marginTop: number;
};

/**
 * Says a message of yours did not go, under its words. The red mark by the
 * time alone read as nothing; tapping the row already retries (the classic
 * row's press), so the note names that. The row mounts it only for a failed
 * send, from the pending entry it already reads.
 */
export const SendFailedNote = memo(function SendFailedNote({
  marginTop,
}: SendFailedNoteProps): ReactElement {
  return (
    <Text
      className='text-[12px] leading-4 font-medium text-spaces-negative'
      style={{ marginTop }}
      accessibilityRole='alert'
      accessibilityLiveRegion='polite'
    >
      Not sent · Tap to retry
    </Text>
  );
});
