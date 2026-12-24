import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import type { PendingAction } from '@/src/features/xyne-ai/api/xyneAIEvents';
import { PendingActions } from '@/src/features/xyne-ai/components/PendingActions';

jest.mock('uniwind', () => ({ useCSSVariable: (): string => '#000' }));

const params = { slug: 'helper', systemPrompt: `${'Be brief.\n'.repeat(500)}Last line.` };
const action: PendingAction = {
  id: 'a1',
  serverType: 'agent-tools',
  tool: 'update-agent',
  params,
  signature: 'sig',
  resolution: undefined,
};

describe('PendingActions', () => {
  it('shows every argument in full before it is approved', () => {
    render(<PendingActions actions={[action]} onRespond={jest.fn(async () => undefined)} />);
    const shown = screen.getByText(/Last line\./);
    expect(shown.props['children']).toBe(JSON.stringify(params, null, 2));
    expect(shown.props['numberOfLines']).toBeUndefined();
  });

  it('approves the action it shows', async () => {
    const onRespond = jest.fn(async () => undefined);
    render(<PendingActions actions={[action]} onRespond={onRespond} />);
    fireEvent.press(screen.getByText('Approve'));
    expect(onRespond).toHaveBeenCalledWith(action, true);
    expect(await screen.findByText('Approve')).toBeTruthy();
  });
});
