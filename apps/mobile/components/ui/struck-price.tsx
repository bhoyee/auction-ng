import { StyleSheet, Text, View } from 'react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import { formatNaira } from '@auction-ng/shared/money';

/**
 * Retail price with a clearly visible strike (owner, 2026-12-13). Android's
 * text strike is a hairline that is hard to see, so the line is drawn over
 * the text instead, 2 px thick in ink colour.
 */
export function StruckPrice({
  kobo,
  size = 'small',
}: {
  kobo: number;
  size?: 'small' | 'regular';
}) {
  const label = formatNaira(kobo);
  return (
    <View
      style={st.wrap}
      accessible
      accessibilityLabel={`Retail price ${label}, crossed out`}
    >
      <Text style={[st.text, size === 'regular' && st.regular]}>{label}</Text>
      <View style={st.line} pointerEvents="none" />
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
  },
  regular: { fontSize: 14, lineHeight: 20 },
  line: {
    position: 'absolute',
    left: -1,
    right: -1,
    top: '50%',
    height: 2,
    marginTop: -1,
    borderRadius: 1,
    backgroundColor: t.colors.ink,
  },
});
