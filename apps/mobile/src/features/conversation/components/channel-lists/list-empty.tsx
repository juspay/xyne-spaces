import type { ReactElement, ReactNode } from 'react';
import { Text, View } from 'react-native';

import {
  EmptyStateIllustration,
  type EmptyIllustrationName,
} from '@/src/components/ui/empty-state';

type ListEmptyProps = {
  /** What the list holds: files, links, pins… */
  illustration: EmptyIllustrationName;
  title: string;
  body: string;
  /** An action under the text, such as Try again. */
  children?: ReactNode;
  /**
   * `center`: in the middle of the room the list gives it (its content must
   * grow to fill it). `top`: just under what is above it, for a search whose
   * keyboard covers the lower half.
   */
  placement?: 'center' | 'top';
};

/** What a list shows with nothing in it: the illustration, a title and a line. */
export function ListEmpty({
  illustration,
  title,
  body,
  children,
  placement = 'center',
}: ListEmptyProps): ReactElement {
  return (
    <View
      className={
        placement === 'center'
          ? 'flex-1 items-center justify-center px-8 py-6'
          : 'items-center px-8 pb-6 pt-10'
      }
    >
      <EmptyStateIllustration name={illustration} />
      <Text className='mt-5 text-center text-h3 font-spaces-semibold text-spaces-foreground'>
        {title}
      </Text>
      <Text className='mt-1.5 text-center text-body-sm font-spaces-normal text-spaces-muted'>
        {body}
      </Text>
      {children}
    </View>
  );
}
