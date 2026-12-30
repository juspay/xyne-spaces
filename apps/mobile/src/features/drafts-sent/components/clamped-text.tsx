import { useState, type ReactElement } from 'react';
import { Text, View, type StyleProp, type TextStyle } from 'react-native';

/**
 * Text shown in at most `lines` lines that says whether any of it is hidden. The full text is laid
 * out unseen beside it at the same width, and the heights compared: line counts from onTextLayout
 * differ between iOS and Android when lines are clipped.
 */
export function ClampedText({
  children,
  lines,
  className,
  style,
  onCutChange,
}: {
  children: string;
  lines: number;
  className: string;
  style?: StyleProp<TextStyle>;
  onCutChange: (isCut: boolean) => void;
}): ReactElement {
  const [shownHeight, setShownHeight] = useState<number | null>(null);
  const [fullHeight, setFullHeight] = useState<number | null>(null);

  const report = (shown: number | null, full: number | null): void => {
    if (shown !== null && full !== null) onCutChange(full > shown + 1);
  };

  return (
    <View>
      <Text
        numberOfLines={lines}
        className={className}
        {...(style ? { style } : {})}
        onLayout={(event): void => {
          const height = event.nativeEvent.layout.height;
          setShownHeight(height);
          report(height, fullHeight);
        }}
      >
        {children}
      </Text>
      <Text
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
        pointerEvents='none'
        className={className}
        style={[style, { position: 'absolute', left: 0, right: 0, opacity: 0 }]}
        onLayout={(event): void => {
          const height = event.nativeEvent.layout.height;
          setFullHeight(height);
          report(shownHeight, height);
        }}
      >
        {children}
      </Text>
    </View>
  );
}
