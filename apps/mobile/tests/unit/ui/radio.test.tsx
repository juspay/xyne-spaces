import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState, type ReactElement } from 'react';

const mockSelection = jest.fn();

jest.mock('uniwind', () => ({
  useCSSVariable: () => '#abcdef',
  useUniwind: () => ({ theme: 'light' }),
}));
jest.mock('@/src/utils/haptics', () => ({ haptics: { selection: () => mockSelection() } }));
// The native circle, as a plain view that exposes what it was told to draw.
jest.mock('@/modules/xyne-radio', () => {
  const { View } = require('react-native');
  return {
    RadioMark: ({ checked }: { checked: boolean }) => (
      <View testID={checked ? 'mark-checked' : 'mark-unchecked'} />
    ),
  };
});

import { Radio } from '@/src/ui/radio';

const OPTIONS = ['Everybody', 'My Contacts', 'Nobody'] as const;

function Controlled({ onChange }: { onChange: (value: string) => void }): ReactElement {
  const [value, setValue] = useState('My Contacts');
  return (
    <Radio.Group
      value={value}
      onValueChange={next => {
        setValue(next);
        onChange(next);
      }}
    >
      <Radio.Header>Who can see my phone number?</Radio.Header>
      {OPTIONS.map(option => (
        <Radio.Item key={option} value={option}>
          {option}
        </Radio.Item>
      ))}
    </Radio.Group>
  );
}

const checkedStates = (): (boolean | undefined)[] =>
  screen
    .getAllByRole('radio')
    .map(
      radio => (radio.props['accessibilityState'] as { checked?: boolean } | undefined)?.checked,
    );

describe('Radio', () => {
  beforeEach(() => {
    mockSelection.mockClear();
  });

  it('checks exactly the selected item', () => {
    render(<Controlled onChange={jest.fn()} />);

    expect(checkedStates()).toEqual([false, true, false]);
    expect(screen.getAllByTestId('mark-checked')).toHaveLength(1);
    expect(screen.getByText('Who can see my phone number?')).toBeTruthy();
  });

  it('moves the selection in one change when another item is pressed', () => {
    const onChange = jest.fn();
    render(<Controlled onChange={onChange} />);

    fireEvent.press(screen.getByText('Nobody'));

    expect(onChange).toHaveBeenCalledWith('Nobody');
    expect(checkedStates()).toEqual([false, false, true]);
    expect(mockSelection).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the selected item is pressed again', () => {
    const onChange = jest.fn();
    render(<Controlled onChange={onChange} />);

    fireEvent.press(screen.getByText('My Contacts'));

    expect(onChange).not.toHaveBeenCalled();
    expect(mockSelection).not.toHaveBeenCalled();
  });

  it('keeps its own selection when not controlled', () => {
    render(
      <Radio.Group defaultValue='a'>
        <Radio.Item value='a'>A</Radio.Item>
        <Radio.Item value='b'>B</Radio.Item>
      </Radio.Group>,
    );

    fireEvent.press(screen.getByText('B'));

    expect(checkedStates()).toEqual([false, true]);
  });

  it('ignores presses on a disabled item', () => {
    const onChange = jest.fn();
    render(
      <Radio.Group defaultValue='a' onValueChange={onChange}>
        <Radio.Item value='a'>A</Radio.Item>
        <Radio.Item value='b' disabled>
          B
        </Radio.Item>
      </Radio.Group>,
    );

    fireEvent.press(screen.getByText('B'));

    expect(onChange).not.toHaveBeenCalled();
    expect(checkedStates()).toEqual([true, false]);
  });

  it('lays out composed rows with the same parts', () => {
    render(
      <Radio.Group defaultValue='b'>
        <Radio.Item value='a'>
          <Radio.Label>Composed A</Radio.Label>
          <Radio.Indicator />
        </Radio.Item>
        <Radio.Item value='b'>
          <Radio.Label>Composed B</Radio.Label>
          <Radio.Indicator />
        </Radio.Item>
      </Radio.Group>,
    );

    expect(screen.getByText('Composed A')).toBeTruthy();
    expect(screen.getAllByTestId('mark-checked')).toHaveLength(1);
  });

  it('refuses parts used outside a group', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Radio.Item value='a'>A</Radio.Item>)).toThrow(
      '<Radio.Item> must be inside <Radio.Group>',
    );
  });
});
