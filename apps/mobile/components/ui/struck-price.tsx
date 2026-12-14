import { useState } from 'react';
import { StyleSheet, Text, View, type TextLayoutEvent } from 'react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import { formatNaira } from '@auction-ng/shared/money';

const lineHeight = 2;

/**
 * Retail price with a clearly visible strike (owner, 2026-12-13). Android's
 * text strike is a hairline that is hard to see, so a 2 px ink line is drawn
 * over the text. The box centre is not the digits' centre on Android (font
 * padding pushes glyphs up), which made the line look like an underline, so
 * its position comes from the font's own baseline and cap height.
 */
export function StruckPrice({
  kobo,
  size = 'small',
}: {
  kobo: number;
  size?: 'small' | 'regular';
}) {
  const label = formatNaira(kobo);
  const [lineTop, setLineTop] = useState<number | null>(null);

  function onTextLayout(event: TextLayoutEvent) {
    const first = event.nativeEvent.lines[0];
    if (!first) return;
    const baseline = first.y + first.ascender;
    const cap = first.capHeight > 0 ? first.capHeight : first.ascender * 0.7;
    const middle = baseline - cap / 2;
    if (Number.isFinite(middle)) setLineTop(middle - lineHeight / 2);
  }

  return (
    <View
      style={st.wrap}
      accessible
      accessibilityLabel={`Retail price ${label}, crossed out`}
    >
      <Text
        style={[st.text, size === 'regular' && st.regular]}
        onTextLayout={onTextLayout}
      >
        {label}
      </Text>
      <View
        style={[st.line, lineTop === null ? st.lineFallback : { top: lineTop }]}
        pointerEvents="none"
      />
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { alignSelf: 'flex-start', justifyContent: 'center' },
  text: {
    fontSize: 12,
    lineHeight: 16,
    color: t.colors['slate-600'],
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  regular: { fontSize: 14, lineHeight: 20 },
  line: {
    position: 'absolute',
    left: -1,
    right: -1,
    height: lineHeight,
    borderRadius: 1,
    backgroundColor: t.colors.ink,
  },
  lineFallback: { top: '45%' },
});
