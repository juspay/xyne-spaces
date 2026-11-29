import type { ReactElement } from 'react';
import Avatar from '../ui/Avatar/Avatar';

/**
 * An agent's avatar, always the shared Avatar: its Spaces bot user's picture
 * when known, else Avatar's letter fallback from the agent's name. The composer's agent picker, the conversation header and
 * the agent info modal all draw agents with it.
 */
export function AgentGlyph({
  name,
  size = 20,
  userId,
  rounded = false,
}: {
  color?: string | undefined;
  name: string;
  size?: number;
  /** A circle instead of the default rounded square. */
  rounded?: boolean;
  /** The agent's Spaces bot user: when it is known here, draw the avatar a
   *  channel shows for the agent (its picture, or Spaces' letter fallback). */
  userId?: string | undefined;
}): ReactElement {
  return (
    <span aria-hidden className='inline-flex shrink-0' style={{ width: size, height: size }}>
      <Avatar
        userId={userId ?? null}
        name={name.trim() || '?'}
        size={size < 18 ? 'xs' : size < 24 ? 'sm' : 'rg'}
        showActiveStatus={false}
        rounded={rounded}
        className='size-full'
      />
    </span>
  );
}
