import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import { Check, Circle, KeyRound } from 'lucide-react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import {
  generatePassword,
  passwordChecks,
  passwordStrength,
  passwordStrengthLabels,
  type PasswordStrength,
} from '@auction-ng/shared/password';

// Live password rules under the sign-up and new-password fields, plus a
// "Suggest a strong password" button that fills both fields. The suggested
// password is selectable so it can be copied with a long press.

const meterColour: Record<PasswordStrength, string> = {
  weak: t.colors['outbid-600'],
  fair: t.colors['danfo-400'],
  strong: t.colors['win-600'],
};
const meterFilled: Record<PasswordStrength, number> = {
  weak: 1,
  fair: 2,
  strong: 3,
};

export function PasswordGuide({
  password,
  confirm,
  onSuggest,
  disabled,
}: {
  password: string;
  confirm: string;
  onSuggest: (value: string) => void;
  disabled?: boolean;
}) {
  const [suggested, setSuggested] = useState('');
  const checks = passwordChecks(password, confirm);
  const strength = passwordStrength(password);
  const showSuggested = suggested !== '' && suggested === password;
  return (
    <View style={g.wrap}>
      {checks.map((check) => (
        <View
          key={check.key}
          style={g.row}
          accessible
          accessibilityLabel={`${check.label}, ${check.met ? 'done' : 'not yet'}`}
        >
          {check.met ? (
            <Check size={16} color={t.colors['win-600']} />
          ) : (
            <Circle size={16} color={t.colors['slate-600']} />
          )}
          <Text style={[g.text, check.met && g.met]}>{check.label}</Text>
        </View>
      ))}
      {password.length > 0 && (
        <View
          style={g.row}
          accessible
          accessibilityLabel={`Strength: ${passwordStrengthLabels[strength]}`}
        >
          <View style={g.meter}>
            {[0, 1, 2].map((i) => (
              <View
                key={i}
                style={[
                  g.bar,
                  i < meterFilled[strength] && {
                    backgroundColor: meterColour[strength],
                  },
                ]}
              />
            ))}
          </View>
          <Text style={g.text}>
            Strength: {passwordStrengthLabels[strength]}
          </Text>
        </View>
      )}
      {showSuggested ? (
        <View style={g.suggested} accessibilityLiveRegion="polite">
          <Text style={g.note}>
            We filled in this password. Save it in your password manager or
            write it down somewhere safe before you continue. Press and hold to
            copy it.
          </Text>
          <Text selectable style={g.code}>
            {suggested}
          </Text>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => {
            const value = generatePassword((count) =>
              Crypto.getRandomBytes(count),
            );
            setSuggested(value);
            onSuggest(value);
          }}
          style={({ pressed }) => [
            g.suggest,
            pressed && g.pressed,
            disabled && g.disabled,
          ]}
        >
          <KeyRound size={16} color={t.colors['indigo-900']} />
          <Text style={g.suggestText}>Suggest a strong password</Text>
        </Pressable>
      )}
    </View>
  );
}

const g = StyleSheet.create({
  wrap: { width: '100%', gap: t.spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
  text: { ...t.typography.secondary, color: t.colors['slate-600'] },
  met: { color: t.colors['win-600'] },
  meter: { flexDirection: 'row', gap: 2 },
  bar: {
    width: 14,
    height: 6,
    borderRadius: 3,
    backgroundColor: t.colors.line,
  },
  suggest: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.sm,
    minHeight: t.layout.touch,
    paddingHorizontal: t.spacing.md,
    borderWidth: 1,
    borderColor: t.colors.line,
    borderRadius: t.radius.control,
    backgroundColor: t.colors.surface,
  },
  suggestText: {
    ...t.typography.secondary,
    fontWeight: '600',
    color: t.colors['indigo-900'],
  },
  pressed: { opacity: t.opacity.disabled },
  disabled: { opacity: t.opacity.disabled },
  suggested: {
    gap: t.spacing.sm,
    padding: t.spacing.md,
    borderRadius: t.radius.control,
    backgroundColor: t.colors['indigo-50'],
  },
  note: { ...t.typography.secondary, color: t.colors.ink },
  code: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    color: t.colors['indigo-900'],
  },
});
