import { useSelector } from '@xstate/react';
import { useZero } from './useZero';
import { mutators } from '../zero/mutators';
import { stateMachineActor } from '../machines/stateMachine';

export const useShowChannelAgentThreads = (): {
  showChannelAgentThreads: boolean;
  setShowChannelAgentThreads: (value: boolean) => void;
} => {
  const zero = useZero();
  const userPreference = useSelector(stateMachineActor, state => state.context.userPreference);

  const showChannelAgentThreads = userPreference?.showChannelAgentThreads ?? false;

  const setShowChannelAgentThreads = (value: boolean): void => {
    void zero.mutate(
      mutators.userPreference.setShowChannelAgentThreads({
        id: userPreference?.id ?? crypto.randomUUID(),
        showChannelAgentThreads: value,
        timestamp: Date.now(),
      }),
    );
  };

  return { showChannelAgentThreads, setShowChannelAgentThreads };
};
