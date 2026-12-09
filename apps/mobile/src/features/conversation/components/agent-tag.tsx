import { memo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import {
  AGENT_TAG_PADDING_X,
  AGENT_TAG_PADDING_Y,
  AGENT_TAG_RADIUS,
} from '../constants/message-rows';

const TAG_STYLE = {
  borderRadius: AGENT_TAG_RADIUS,
  paddingHorizontal: AGENT_TAG_PADDING_X,
  paddingVertical: AGENT_TAG_PADDING_Y,
} as const;

/** "AGENT" beside the name of a bot, app or agent. */
export const AgentTag = memo(function AgentTag(): ReactElement {
  return (
    <View className='shrink-0 bg-spaces-surface' style={TAG_STYLE}>
      <Text className='text-[11px] font-semibold uppercase tracking-[0.22px] text-spaces-muted'>
        AGENT
      </Text>
    </View>
  );
});
