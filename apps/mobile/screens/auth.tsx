import { useKeyboardFieldFocus } from '../components/ui/keyboard-form-scroll';
import { useEffect, useState, useRef, type ComponentRef } from 'react';
import { View, Pressable, Switch, TextInput } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react-native';
import { Page, Notice } from '../components/ui/page';
import { Body, Button, Input, Tabs } from '../components/ui/controls';
import { n } from '../components/ui/native-styles';
import { colors } from '../components/ui/styles';
import { useSession } from '../lib/session';
import { safeMobilePath } from '../lib/config';
import { authStyles as a } from '../components/ui/auth-styles';
import { verifyLoginStep } from '../lib/login-verification';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  emailFieldProblem,
  phoneFieldProblem,
  RESEND_CODE_AFTER_SECONDS,
} from '@auction-ng/shared/auth-schemas';
import { passwordProblem } from '@auction-ng/shared/password';
import { PasswordGuide } from '../components/ui/password-guide';
function AuthInput(props: React.ComponentProps<typeof Input>) {
  const reveal = useKeyboardFieldFocus();
  return (
    <Input
      {...props}
      onFocus={(event) => {
        reveal?.();
        props.onFocus?.(event);
      }}
    />
  );
}
export function Password({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <View style={a.password}>
      <AuthInput
        label={label}
        style={a.passwordInput}
        value={value}
        onChangeText={onChange}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable
        style={({ pressed }) => [a.eye, pressed && a.pressed]}
        accessibilityRole="button"
        accessibilityLabel={visible ? 'Hide password' : 'Show password'}
        onPress={() => setVisible((v) => !v)}
      >
        {visible ? (
          <EyeOff color={colors['indigo-900']} />
        ) : (
          <Eye color={colors['indigo-900']} />
        )}
      </Pressable>
    </View>
  );
}
export function CodeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (s: string) => void;
}) {
  const refs = useRef<(ComponentRef<typeof TextInput> | null)[]>([]);
  const [focused, setFocused] = useState<number | null>(null);
  const reveal = useKeyboardFieldFocus();
  return (
    <View style={n.otp}>
      {Array.from({ length: 6 }, (_, i) => (
        <TextInput
          key={i}
          onFocus={() => {
            setFocused(i);
            reveal?.();
          }}
          onBlur={() => setFocused(null)}
          ref={(el) => {
            refs.current[i] = el;
          }}
          accessibilityLabel={i === 0 ? 'Six-digit code' : `Digit ${i + 1}`}
          value={value[i] ?? ''}
          keyboardType="number-pad"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={i === 0 ? 6 : 1}
          style={[
            n.digit,
            !!value[i] && n.digitFilled,
            focused === i && n.digitFocused,
          ]}
          onChangeText={(text) => {
            const digits = text.replace(/\D/g, '');
            if (digits.length > 1) {
              onChange(digits.slice(0, 6));
              refs.current[5]?.focus();
              return;
            }
            const next = value.split('');
            next[i] = digits;
            onChange(next.join('').slice(0, 6));
            if (digits) refs.current[Math.min(i + 1, 5)]?.focus();
          }}
          onKeyPress={({ nativeEvent }) => {
            if (nativeEvent.key === 'Backspace' && !value[i])
              refs.current[Math.max(0, i - 1)]?.focus();
          }}
        />
      ))}
    </View>
  );
}
export default function AuthScreen() {
  const { manager, ready } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ next?: string; expired?: string }>();
  const [mode, setMode] = useState('login'),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [name, setName] = useState(''),
    [phone, setPhone] = useState(''),
    [newsAndOffers, setNewsAndOffers] = useState(false),
    [challenge, setChallenge] = useState(''),
    [code, setCode] = useState(''),
    [factor, setFactor] = useState(''),
    [factorRequired, setFactorRequired] = useState(false),
    [recovery, setRecovery] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (params.expired === '1')
      setError(
        'Your session expired for your security. Sign in again to continue.',
      );
  }, [params.expired]);
  // When the last code went out, for the "Send a new code" wait.
  const [sentAt, setSentAt] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState('');
  useEffect(() => {
    if (!challenge) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [challenge]);
  const resendIn = Math.max(
    0,
    Math.ceil((sentAt + RESEND_CODE_AFTER_SECONDS * 1000 - clock) / 1000),
  );
  async function resend() {
    if (!challenge || resendIn > 0 || resending || !ready) return;
    setResending(true);
    setError('');
    setResent('');
    try {
      const result = await manager.auth.resendCode(challenge);
      setChallenge(result.challengeId);
      setCode('');
      setSentAt(Date.now());
      setClock(Date.now());
      setResent(`We sent a new code to ${email}.`);
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 429
          ? 'Please wait a little before asking for another code.'
          : 'We could not send a new code. Check your connection and try again.',
      );
    } finally {
      setResending(false);
    }
  }
  // A field is checked once the buyer leaves it (or submits), then on every
  // change, so the message clears as soon as it is fixed.
  const [touched, setTouched] = useState({ phone: false, email: false });
  const phoneError = touched.phone
    ? (phoneFieldProblem(phone) ?? undefined)
    : undefined;
  // Set when sign-up finds the email already has an account; shown under the
  // field until the email is changed.
  const [takenEmail, setTakenEmail] = useState('');
  const [takenReason, setTakenReason] = useState('');
  const emailError =
    (touched.email ? emailFieldProblem(email) : null) ??
    (mode === 'signup' && takenEmail && takenEmail === email.trim()
      ? `${takenReason} Use Sign in above, or Forgot password.`
      : undefined);
  async function submit() {
    if (busy || !ready) return;
    setTouched({ phone: true, email: true });
    setBusy(true);
    setError('');
    try {
      if (!challenge) {
        const badEmail = emailFieldProblem(email);
        if (badEmail) throw Error(badEmail);
        if (mode === 'signup') {
          // A Nigerian mobile number is required (owner, 2026-12-02).
          const badPhone = phone
            ? phoneFieldProblem(phone)
            : 'Enter your phone number';
          if (badPhone) throw Error(badPhone);
          const problem = passwordProblem(password, confirm);
          if (problem) throw Error(problem);
        }
        const result = await manager.auth.requestCode(
          email,
          password,
          mode === 'reset' ? 'reset' : mode === 'signup' ? 'signup' : 'login',
          name,
          '',
          mode === 'signup' && newsAndOffers,
          mode === 'signup' ? phone : '',
        );
        setChallenge(result.challengeId);
        setSentAt(Date.now());
        setClock(Date.now());
        setResent('');
        setPassword('');
        setConfirm('');
        setCode('');
        setFactor('');
        setFactorRequired(false);
        setRecovery(false);
      } else if (mode === 'reset') {
        const problem = passwordProblem(password, confirm);
        if (problem) throw Error(problem);
        await manager.auth.resetPassword(
          challenge,
          code,
          password,
          factorRequired
            ? { method: recovery ? 'recovery' : 'authenticator', code: factor }
            : undefined,
        );
        await manager.invalidate();
        setChallenge('');
        setMode('login');
        setPassword('');
        setCode('');
        setConfirm('');
        setFactor('');
        setFactorRequired(false);
        setRecovery(false);
        setError('Password updated. Sign in with your new password.');
      } else {
        const verified = await verifyLoginStep(() =>
          manager.auth.verifyCode(
            challenge,
            code,
            factorRequired
              ? {
                  method: recovery ? 'recovery' : 'authenticator',
                  code: factor,
                }
              : undefined,
          ),
        );
        if (verified.step === 'authenticator') {
          setFactorRequired(true);
          setFactor('');
          if (verified.invalid)
            setError('Check your authenticator or recovery code.');
          return;
        }
        await manager.signIn(verified.session);
        setCode('');
        setFactor('');
        router.replace(safeMobilePath(params.next) as '/');
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code?.startsWith('TWO_FACTOR')) {
        setFactorRequired(true);
        setError(
          cause.code === 'TWO_FACTOR_INVALID'
            ? 'Check your authenticator or recovery code.'
            : 'Enter your authenticator code to finish signing in.',
        );
      } else {
        if (
          cause instanceof ApiError &&
          cause.code === 'FIELD_ERROR' &&
          cause.field === 'email'
        ) {
          setTakenEmail(email.trim());
          setTakenReason(
            `${(cause.detail ?? 'This email already has an account').split('. ', 1)[0]}.`,
          );
        }
        setError(
          cause instanceof ApiError
            ? cause.code === 'FIELD_ERROR' && cause.detail
              ? cause.detail
              : cause.status === 429
                ? 'Too many attempts. Wait before trying again.'
                : cause.status === 401 && !challenge
                  ? 'Invalid email or password.'
                  : challenge
                    ? 'The code could not be verified. Check it and retry.'
                    : 'Check your details and connection, then retry.'
            : cause instanceof Error
              ? cause.message
              : 'Something went wrong. Retry.',
        );
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page
      tabBar={false}
      title={
        factorRequired
          ? 'Two-step verification'
          : challenge
            ? 'Verify your email'
            : mode === 'signup'
              ? 'Join GiddyDeal'
              : mode === 'reset'
                ? 'Reset password'
                : 'Welcome back'
      }
    >
      <View style={a.heading}>
        <View style={a.headingRow}>
          <ShieldCheck size={28} color={colors['indigo-900']} />
          {/* One line on every phone width; shrinks rather than wraps. */}
          <Body
            tone="section"
            style={a.headingText}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
          >
            {factorRequired
              ? 'One last security check'
              : challenge
                ? 'Check your inbox'
                : mode === 'reset'
                  ? "Let's get you back in"
                  : mode === 'signup'
                    ? 'Your next win starts here'
                    : 'Good to see you again'}
          </Body>
        </View>
        <Body style={a.copy}>
          {factorRequired
            ? 'Use your authenticator app or a single-use recovery code.'
            : challenge
              ? `We sent a six-digit code to ${email}.`
              : mode === 'reset'
                ? 'Enter your account email to request a password recovery code.'
                : 'One account for your deals, wallet and pickups.'}
        </Body>
      </View>
      <View style={a.form}>
        <Notice message={error} onClose={() => setError('')} />
        {!challenge ? (
          <>
            {mode !== 'reset' && (
              <Tabs
                label="Account access"
                items={['Sign in', 'Create account'].map((value) => ({
                  value,
                  label: value,
                  panel: null,
                }))}
                value={mode === 'signup' ? 'Create account' : 'Sign in'}
                onChange={(label) => {
                  if (busy) return;
                  setMode(label === 'Sign in' ? 'login' : 'signup');
                  setTouched({ phone: false, email: false });
                  setError('');
                  setPassword('');
                  setConfirm('');
                }}
              />
            )}
            {mode === 'signup' && (
              <AuthInput
                label="Full name"
                value={name}
                onChangeText={setName}
                autoComplete="name"
              />
            )}
            {mode === 'signup' && (
              <AuthInput
                label="Phone number"
                value={phone}
                // Exactly 11 digits: numbers only, no "+" or spaces.
                onChangeText={(value) =>
                  setPhone(value.replace(/\D/g, '').slice(0, 11))
                }
                keyboardType="number-pad"
                onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                error={phoneError}
                autoComplete="tel"
                maxLength={11}
                placeholder="08031234567"
              />
            )}
            <AuthInput
              label="Email address"
              value={email}
              onChangeText={setEmail}
              onBlur={() => setTouched((t) => ({ ...t, email: true }))}
              error={emailError}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
            />
            {mode !== 'reset' && (
              <Password
                label="Password"
                value={password}
                onChange={setPassword}
              />
            )}
            {mode === 'signup' && (
              <Password
                label="Confirm password"
                value={confirm}
                onChange={setConfirm}
              />
            )}
            {mode === 'signup' && (
              <PasswordGuide
                password={password}
                confirm={confirm}
                disabled={busy}
                onSuggest={(value) => {
                  setPassword(value);
                  setConfirm(value);
                }}
              />
            )}
            {mode === 'signup' && (
              <View style={n.between}>
                <Body style={n.grow}>Send me news and offers</Body>
                <Switch
                  accessibilityLabel="Send me news and offers"
                  value={newsAndOffers}
                  onValueChange={setNewsAndOffers}
                />
              </View>
            )}
          </>
        ) : (
          <>
            {!factorRequired && <CodeInput value={code} onChange={setCode} />}
            {mode === 'reset' && !factorRequired && (
              <>
                <Password
                  label="New password"
                  value={password}
                  onChange={setPassword}
                />
                <Password
                  label="Confirm password"
                  value={confirm}
                  onChange={setConfirm}
                />
                <PasswordGuide
                  password={password}
                  confirm={confirm}
                  disabled={busy}
                  onSuggest={(value) => {
                    setPassword(value);
                    setConfirm(value);
                  }}
                />
              </>
            )}
            {factorRequired && (
              <>
                {recovery ? (
                  <AuthInput
                    label="Recovery code"
                    value={factor}
                    onChangeText={setFactor}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                ) : (
                  <CodeInput value={factor} onChange={setFactor} />
                )}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onPress={() => {
                    setRecovery((v) => !v);
                    setFactor('');
                    setError('');
                  }}
                >
                  {recovery ? 'Use authenticator' : 'Use a recovery code'}
                </Button>
              </>
            )}
          </>
        )}
        <Button
          busy={busy}
          disabled={
            !ready ||
            (challenge
              ? factorRequired
                ? !factor.trim()
                : code.length !== 6
              : false)
          }
          fullWidth
          onPress={() => void submit()}
        >
          {factorRequired
            ? 'Verify and finish'
            : challenge
              ? 'Verify email code'
              : mode === 'reset'
                ? 'Send recovery code'
                : 'Continue securely'}
        </Button>
        {challenge ? (
          <>
            {!factorRequired && (
              <>
                <Notice
                  tone="success"
                  compact
                  message={resent}
                  onClose={() => setResent('')}
                />
                <Button
                  variant="secondary"
                  busy={resending}
                  disabled={busy || resendIn > 0}
                  fullWidth
                  onPress={() => void resend()}
                >
                  {resendIn > 0
                    ? `Send a new code in ${Math.floor(resendIn / 60)}:${String(resendIn % 60).padStart(2, '0')}`
                    : 'Send a new code'}
                </Button>
                <Body tone="fine">
                  Not in your inbox? Check spam or promotions.
                </Body>
              </>
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onPress={() => {
                setChallenge('');
                setCode('');
                setFactorRequired(false);
                setFactor('');
                setRecovery(false);
                setPassword('');
                setConfirm('');
                setError('');
                setResent('');
              }}
            >
              Change my details
            </Button>
          </>
        ) : mode === 'signup' ? (
          // Sign-up offers sign-in; password recovery belongs to sign-in.
          <Button
            variant="ghost"
            singleLine
            fullWidth
            disabled={busy}
            onPress={() => {
              setMode('login');
              setTouched({ phone: false, email: false });
              setPassword('');
              setConfirm('');
              setError('');
            }}
          >
            Already have an account? Sign in
          </Button>
        ) : (
          <Button
            variant="ghost"
            disabled={busy}
            onPress={() => {
              setMode(mode === 'reset' ? 'login' : 'reset');
              setPassword('');
              setConfirm('');
              setError('');
            }}
          >
            {mode === 'reset' ? 'Back to sign in' : 'Forgot password?'}
          </Button>
        )}
      </View>
    </Page>
  );
}
