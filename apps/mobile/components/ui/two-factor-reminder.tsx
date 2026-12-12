import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ShieldCheck, X } from 'lucide-react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import {
  TWO_FACTOR_REMINDER_BUYER_MESSAGE,
  TWO_FACTOR_REMINDER_TITLE,
  twoFactorReminderDue,
  twoFactorReminderKey,
  twoFactorReminderSnoozeUntil,
} from '@auction-ng/shared/two-factor-reminder';
import { useSession } from '../../lib/session';
import { Body } from './controls';

/**
 * Buyers without two-step sign-in (2026-12-11). Calm indigo, hidden for a
 * week when closed, gone once the session says 2FA is on.
 */
export function TwoFactorReminder() {
  const { session } = useSession();
  const router = useRouter();
  const user = session?.user;
  const owner = user?.role === 'buyer' ? user.id : undefined;
  const enabled = user?.twoFactorEnabled;
  const [due, setDue] = useState(false);
  useEffect(() => {
    setDue(false);
    if (!owner) return;
    let active = true;
    void AsyncStorage.getItem(twoFactorReminderKey(owner))
      .catch(() => null)
      .then((value) => {
        if (active) setDue(twoFactorReminderDue(enabled, value, Date.now()));
      });
    return () => {
      active = false;
    };
  }, [owner, enabled]);
  if (!owner || !due) return null;
  const close = () => {
    setDue(false);
    void AsyncStorage.setItem(
      twoFactorReminderKey(owner),
      twoFactorReminderSnoozeUntil(Date.now()),
    ).catch(() => {});
  };
  return (
    <View style={r.box} accessibilityLabel="Two-step sign-in reminder">
      <ShieldCheck color={t.colors['indigo-900']} size={20} />
      <View style={r.copy}>
        <Body tone="section" style={r.title}>
          {TWO_FACTOR_REMINDER_TITLE}
        </Body>
        <Body tone="secondary">{TWO_FACTOR_REMINDER_BUYER_MESSAGE}</Body>
        <Pressable
          accessibilityRole="link"
          onPress={() => router.push('/profile')}
          style={r.action}
        >
          <Body style={r.actionText}>Turn on two-step sign-in</Body>
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Hide this reminder for 7 days"
        onPress={close}
        style={r.close}
      >
        <X color={t.colors['slate-600']} size={20} />
      </Pressable>
    </View>
  );
}

const r = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: t.spacing.md,
    paddingVertical: t.spacing.md,
    paddingLeft: t.spacing.lg,
    paddingRight: t.spacing.xs,
    borderRadius: t.radius.control,
    borderWidth: 1,
    borderLeftWidth: 4,
    borderColor: t.colors.line,
    borderLeftColor: t.colors['indigo-900'],
    backgroundColor: t.colors['indigo-50'],
  },
  copy: { flex: 1, gap: t.spacing.xs },
  title: { fontSize: 15, lineHeight: 20 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  actionText: {
    color: t.colors['indigo-900'],
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
  close: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -t.spacing.sm,
  },
});
