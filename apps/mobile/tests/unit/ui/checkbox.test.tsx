import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState, type ReactElement } from 'react';

const mockSelection = jest.fn();

jest.mock('uniwind', () => ({
  useCSSVariable: () => '#abcdef',
  useUniwind: () => ({ theme: 'light' }),
}));
jest.mock('@/src/utils/haptics', () => ({ haptics: { selection: () => mockSelection() } }));
// The native box, as a plain view that exposes what it was told to draw.
jest.mock('@/modules/xyne-checkbox', () => {
  const { View } = require('react-native');
  return {
    CheckboxMark: ({
      checked,
      indeterminate,
      cornerRadius,
    }: {
      checked: boolean;
      indeterminate?: boolean;
      cornerRadius?: number;
    }) => (
      <View
        testID={indeterminate ? 'mark-mixed' : checked ? 'mark-checked' : 'mark-unchecked'}
        accessibilityHint={cornerRadius === undefined ? 'circle' : `rounded:${cornerRadius}`}
      />
    ),
  };
});

import { Checkbox } from '@/src/ui/checkbox';

const OPTIONS = ['mentions', 'replies', 'reactions'] as const;

function Controlled({
  onChange,
  max,
  initial = ['replies'],
}: {
  onChange: (value: string[]) => void;
  max?: number;
  initial?: string[];
}): ReactElement {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <Checkbox.Group
      value={value}
      max={max}
      onValueChange={next => {
        setValue(next);
        onChange(next);
      }}
    >
      <Checkbox.Header>Notify me about</Checkbox.Header>
      <Checkbox.SelectAll>Everything</Checkbox.SelectAll>
      {OPTIONS.map(option => (
        <Checkbox.Item key={option} value={option}>
          {option}
        </Checkbox.Item>
      ))}
    </Checkbox.Group>
  );
}

function row(label: string) {
  return screen.getByRole('checkbox', { name: label });
}

beforeEach(() => {
  mockSelection.mockClear();
});

describe('Checkbox.Group', () => {
  it('toggles items, reporting values in the order they are written', () => {
    const onChange = jest.fn();
    render(<Controlled onChange={onChange} />);

    fireEvent.press(row('reactions'));
    fireEvent.press(row('mentions'));
    expect(onChange).toHaveBeenLastCalledWith(['mentions', 'replies', 'reactions']);

    fireEvent.press(row('replies'));
    expect(onChange).toHaveBeenLastCalledWith(['mentions', 'reactions']);
    expect(mockSelection).toHaveBeenCalledTimes(3);
  });

  it('shows Select all as mixed, then checks and clears everything', () => {
    const onChange = jest.fn();
    render(<Controlled onChange={onChange} />);
    expect(row('Everything').props['accessibilityState']).toMatchObject({ checked: 'mixed' });

    fireEvent.press(row('Everything'));
    expect(onChange).toHaveBeenLastCalledWith(['mentions', 'replies', 'reactions']);
    expect(row('Everything').props['accessibilityState']).toMatchObject({ checked: true });

    fireEvent.press(row('Everything'));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('holds unchecked items back once max is reached', () => {
    const onChange = jest.fn();
    render(<Controlled onChange={onChange} max={2} />);

    fireEvent.press(row('mentions'));
    expect(onChange).toHaveBeenLastCalledWith(['mentions', 'replies']);
    expect(row('reactions').props['accessibilityState']).toMatchObject({ disabled: true });

    fireEvent.press(row('reactions'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('passes the group shape to every mark', () => {
    render(
      <Checkbox.Group shape='rounded'>
        <Checkbox.Item value='a'>A</Checkbox.Item>
      </Checkbox.Group>,
    );
    expect(screen.getByTestId('mark-unchecked').props['accessibilityHint']).toBe('rounded:6');
  });
});

describe('Checkbox.Item on its own', () => {
  it('keeps its own state when uncontrolled', () => {
    const onCheckedChange = jest.fn();
    render(<Checkbox.Item onCheckedChange={onCheckedChange}>Mute</Checkbox.Item>);

    fireEvent.press(row('Mute'));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('mark-checked')).toBeTruthy();

    fireEvent.press(row('Mute'));
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });

  it('becomes checked when pressed while indeterminate', () => {
    const onCheckedChange = jest.fn();
    render(
      <Checkbox.Item checked={false} indeterminate onCheckedChange={onCheckedChange}>
        Some
      </Checkbox.Item>,
    );
    expect(screen.getByTestId('mark-mixed')).toBeTruthy();
    fireEvent.press(row('Some'));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
  });

  it('does nothing while disabled', () => {
    const onCheckedChange = jest.fn();
    render(
      <Checkbox.Item disabled onCheckedChange={onCheckedChange}>
        Locked
      </Checkbox.Item>,
    );
    fireEvent.press(row('Locked'));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
