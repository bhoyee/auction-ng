'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { BuyerStack } from '@auction-ng/ui/web/buyer';
import { FormError } from '@auction-ng/ui/web/form-error';
import { Button } from '@auction-ng/ui/web/button';
import { PasswordInput } from '@auction-ng/ui/web/password-input';
import { PasswordGuide } from '@auction-ng/ui/web/password-guide';
import { passwordProblem } from '@auction-ng/shared/password';
// Not auth-schemas: that pulls zod into every page (the shell includes this
// form). The email check loads it only when it is needed.
import {
  phoneFieldProblem,
  RESEND_CODE_AFTER_SECONDS,
} from '@auction-ng/shared/auth-form';
import { Input } from '@auction-ng/ui/web/input';
import { OtpInput } from '@auction-ng/ui/web/otp-input';
import { TwoFactorInput } from '@auction-ng/ui/web/two-factor-input';
import type { TwoFactorProof } from '@auction-ng/shared/two-factor-schemas';
import { AuthLayout } from '@auction-ng/ui/web/marketplace-sections';
import { ApiError } from '@auction-ng/api-client/auth';
import { useBuyer } from '../lib/session';
import { safeBuyerReturnPath } from '../lib/return-path';
export function SignIn({
  signup = false,
  forgot = false,
}: {
  signup?: boolean;
  forgot?: boolean;
}) {
  const { auth, tokens, ready, setTokens } = useBuyer();
  const router = useRouter();
  const [challenge, setChallenge] = useState(''),
    [email, setEmail] = useState(''),
    [code, setCode] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [name, setName] = useState(''),
    [phone, setPhone] = useState(''),
    [busy, setBusy] = useState(false),
    // Signed in and on the way out: keep the filled form until the next page
    // shows, so empty code boxes never flash up like a second step.
    [leaving, setLeaving] = useState(false),
    [error, setError] = useState(''),
    [done, setDone] = useState(false),
    [website, setWebsite] = useState(''),
    [newsAndOffers, setNewsAndOffers] = useState(false),
    [errorVersion, setErrorVersion] = useState(0),
    // A field is checked once the buyer leaves it (or submits), then on
    // every change, so the message clears as soon as it is fixed.
    [touched, setTouched] = useState({ phone: false, email: false });
  const phoneError = touched.phone
    ? (phoneFieldProblem(phone) ?? undefined)
    : undefined;
  // Set when sign-up finds the email already has an account; shown under the
  // field until the email is changed.
  const [takenEmail, setTakenEmail] = useState('');
  const [takenReason, setTakenReason] = useState('');
  const [emailCheck, setEmailCheck] = useState<
    ((value: string) => string | null) | null
  >(null);
  useEffect(() => {
    if (!touched.email || emailCheck) return;
    void import('@auction-ng/shared/auth-schemas')
      .then((m) => setEmailCheck(() => m.emailFieldProblem))
      .catch(() => undefined);
  }, [touched.email, emailCheck]);
  const emailError =
    (touched.email && emailCheck ? emailCheck(email) : null) ??
    (takenEmail && takenEmail === email.trim() ? takenReason : undefined);
  const dismissError = useCallback(() => setError(''), []);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('expired') === '1')
      setError(
        'Your session expired for your security. Sign in again to continue.',
      );
  }, []);
  const [factorStep, setFactorStep] = useState(false);
  // When the last code went out, for the "Send a new code" wait.
  const [sentAt, setSentAt] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  useEffect(() => {
    if (!challenge) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [challenge]);
  const resendIn = Math.max(
    0,
    Math.ceil((sentAt + RESEND_CODE_AFTER_SECONDS * 1000 - clock) / 1000),
  );
  const resend = async () => {
    if (!auth || !challenge || resendIn > 0 || resending) return;
    setResending(true);
    setError('');
    setResent(false);
    try {
      const result = await auth.resendCode(challenge);
      setChallenge(result.challengeId);
      setCode('');
      setSentAt(Date.now());
      setClock(Date.now());
      setResent(true);
    } catch (error) {
      showError(
        error instanceof ApiError && error.status === 429
          ? 'Please wait a little before asking for another code.'
          : 'We could not send a new code. Check your connection and try again.',
      );
    } finally {
      setResending(false);
    }
  };
  const [factor, setFactor] = useState<TwoFactorProof>({
    method: 'authenticator',
    code: '',
  });
  const showError = (message: string) => {
    setError(message);
    setErrorVersion((value) => value + 1);
  };
  const next = () =>
    safeBuyerReturnPath(
      new URLSearchParams(window.location.search).get('next'),
    );
  useEffect(() => {
    if (ready && tokens && !challenge && !forgot)
      router.replace(
        safeBuyerReturnPath(
          new URLSearchParams(window.location.search).get('next'),
        ),
      );
  }, [ready, tokens, challenge, forgot, router]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!auth || busy || leaving) return;
    setError('');
    setTouched({ phone: true, email: true });
    const badEmail = challenge
      ? null
      : (await import('@auction-ng/shared/auth-schemas')).emailFieldProblem(
          email,
        );
    if (badEmail) {
      showError(badEmail);
      return;
    }
    if (signup && !challenge) {
      // A Nigerian mobile number is required (owner, 2026-12-02).
      const badPhone = phone
        ? phoneFieldProblem(phone)
        : 'Enter your phone number';
      if (badPhone) {
        showError(badPhone);
        return;
      }
    }
    // Checked here, with the reason, rather than by the browser, whose
    // "too short" can't say which field it means.
    if ((signup && !challenge) || (forgot && challenge)) {
      const problem = passwordProblem(password, confirm);
      if (problem) {
        showError(problem);
        return;
      }
    }
    setBusy(true);
    try {
      if (!challenge) {
        const result = await auth.requestCode(
          email,
          forgot ? undefined : password,
          forgot ? 'reset' : signup ? 'signup' : 'login',
          name,
          website,
          signup && newsAndOffers,
          signup ? phone : '',
        );
        setChallenge(result.challengeId);
        setSentAt(Date.now());
        setClock(Date.now());
        setResent(false);
        setPassword('');
        setConfirm('');
      } else if (forgot) {
        await auth.resetPassword(
          challenge,
          code,
          password,
          factorStep ? factor : undefined,
        );
        setTokens(null);
        setPassword('');
        setConfirm('');
        setCode('');
        setDone(true);
      } else {
        const result = await auth.verifyCode(
          challenge,
          code,
          factorStep ? factor : undefined,
        );
        setLeaving(true);
        setTokens(result);
        router.replace(next());
      }
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'TWO_FACTOR_REQUIRED' ||
          error.code === 'TWO_FACTOR_INVALID')
      ) {
        setFactorStep(true);
        if (error.code === 'TWO_FACTOR_INVALID')
          showError(
            'Check your authenticator code, or use an unused recovery code.',
          );
        return;
      }
      // A reason the API chose to show, like a phone already in use.
      if (
        error instanceof ApiError &&
        error.code === 'FIELD_ERROR' &&
        error.detail
      ) {
        if (error.field === 'email') {
          setTakenEmail(email.trim());
          // Just the reason; the links under the field say what to do.
          setTakenReason(`${error.detail.split('. ', 1)[0]}.`);
        }
        showError(error.detail);
        return;
      }
      showError(
        error instanceof ApiError && error.status === 429
          ? signup || forgot || challenge
            ? 'Too many attempts. Wait 15 minutes before trying again.'
            : 'Too many attempts. Wait a while before trying again, or reset your password.'
          : challenge
            ? 'The code could not be verified. Check it or request a new code.'
            : signup
              ? 'We could not continue. Check your details and connection. If you already have an account, sign in or reset your password.'
              : forgot
                ? error instanceof ApiError && error.status === 400
                  ? 'No active account was found for this email. Check the address or create an account.'
                  : 'We could not request a code. Check your connection and try again.'
                : error instanceof ApiError && error.status === 401
                  ? 'Invalid email or password.'
                  : 'We could not sign you in. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout
      title={
        done
          ? 'Password updated'
          : factorStep
            ? 'Authenticator verification'
            : challenge
              ? 'Check your email'
              : forgot
                ? 'Reset your password'
                : signup
                  ? 'Create your account'
                  : 'Welcome back.'
      }
      description={
        done
          ? 'Your password has been saved and previous sessions have been signed out. Sign in with your new password.'
          : factorStep
            ? 'Your email is confirmed. Enter your authenticator code or an unused recovery code to continue.'
            : challenge
              ? forgot
                ? `Enter the six-digit code sent to ${email}. It expires in five minutes.`
                : signup
                  ? `Enter the six-digit code sent to ${email}. It expires in five minutes.`
                  : `Enter the six-digit code sent to ${email}. It expires in five minutes.`
              : forgot
                ? 'Use your verified email to reset your password, or set your first password if you already have an account.'
                : signup
                  ? 'A strong password and email verification protect your account.'
                  : 'Enter your email and password. Then confirm the code we send to your email.'
      }
    >
      {done ? (
        <a className="agn-button agn-button--primary" href="/sign-in">
          Sign in
        </a>
      ) : (
        <form
          onSubmit={(event) => void submit(event)}
          onInvalidCapture={(event) => {
            event.preventDefault();
            const input = event.target;
            if (!(input instanceof HTMLInputElement)) return;
            // Name the field that is wrong; a short phone number once showed
            // the password message.
            const missing: Record<string, string> = {
              name: 'Enter your full name',
              phone: 'Enter your phone number',
              email: 'Enter your email',
              password: 'Enter a password, or use Suggest a strong password',
              confirm: 'Enter your password again',
            };
            const invalid: Record<string, string> = {
              phone: 'Invalid Nigerian mobile number',
              email: 'Invalid email',
              password: 'Use at least 12 characters for your password',
            };
            showError(
              (input.validity.valueMissing
                ? missing[input.name]
                : invalid[input.name]) ??
                (input.validity.valueMissing
                  ? 'Complete all required fields before continuing.'
                  : input.validationMessage),
            );
          }}
        >
          <BuyerStack>
            {error && (
              <FormError
                key={errorVersion}
                message={error}
                onDismiss={dismissError}
              />
            )}
            {signup && !challenge && (
              <label className="agn-auth-trap" aria-hidden="true">
                Company website
                <input
                  name="company_website"
                  value={website}
                  onChange={(event) => setWebsite(event.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                />
              </label>
            )}
            {!challenge && (
              <>
                {signup && (
                  <Input
                    label="Full name"
                    name="name"
                    autoComplete="name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    minLength={1}
                    maxLength={120}
                    required
                  />
                )}
                {signup && (
                  <Input
                    label="Phone number"
                    name="phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    placeholder="08031234567"
                    value={phone}
                    // Exactly 11 digits: numbers only, no "+" or spaces.
                    onChange={(event) =>
                      setPhone(
                        event.target.value.replace(/\D/g, '').slice(0, 11),
                      )
                    }
                    minLength={11}
                    maxLength={11}
                    pattern="0(7[0-2]|8[01]|9[01])[0-9]{8}"
                    onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                    error={phoneError}
                    required
                  />
                )}
                <Input
                  label="Email address"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                  error={emailError}
                  required
                />
                {signup && takenEmail !== '' && takenEmail === email.trim() && (
                  <p className="agn-hint">
                    <a
                      className="agn-auth-inline-link"
                      href={`/sign-in?${new URLSearchParams({ next: next() })}`}
                    >
                      Sign in
                    </a>{' '}
                    or{' '}
                    <a className="agn-auth-inline-link" href="/forgot-password">
                      reset your password
                    </a>
                  </p>
                )}
              </>
            )}
            {factorStep && (
              <TwoFactorInput
                value={factor}
                onChange={setFactor}
                disabled={busy}
              />
            )}
            {challenge && !factorStep && (
              <OtpInput
                label="Six-digit code"
                value={code}
                onValueChange={setCode}
                required
              />
            )}
            {!factorStep &&
              ((!challenge && !forgot) || (challenge && forgot)) && (
                <PasswordInput
                  label={forgot ? 'New password' : 'Password'}
                  name="password"
                  autoComplete={
                    signup || forgot ? 'new-password' : 'current-password'
                  }
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={signup || forgot ? undefined : 12}
                  maxLength={128}
                  hint={
                    signup || forgot
                      ? 'A long, unique passphrase is easier to remember.'
                      : undefined
                  }
                  required
                />
              )}
            {!factorStep &&
              ((signup && !challenge) || (forgot && challenge)) && (
                <PasswordInput
                  label="Confirm password"
                  name="confirm"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  maxLength={128}
                  required
                />
              )}
            {!factorStep &&
              ((signup && !challenge) || (forgot && challenge)) && (
                <PasswordGuide
                  password={password}
                  confirm={confirm}
                  disabled={busy || leaving}
                  onSuggest={(value) => {
                    setPassword(value);
                    setConfirm(value);
                  }}
                />
              )}
            {signup && !challenge && (
              <label className="agn-saved-switch">
                <input
                  type="checkbox"
                  name="news_and_offers"
                  checked={newsAndOffers}
                  onChange={(event) => setNewsAndOffers(event.target.checked)}
                />
                <span>Send me news and offers</span>
              </label>
            )}
            <Button type="submit" busy={busy || leaving} disabled={!auth}>
              {challenge
                ? forgot
                  ? 'Save new password'
                  : 'Verify and sign in'
                : forgot
                  ? 'Send recovery code'
                  : signup
                    ? 'Create account'
                    : 'Continue securely'}
            </Button>
            {challenge && !factorStep && (
              <div className="agn-code-resend">
                {resent && <p role="status">We sent a new code to {email}.</p>}
                <Button
                  variant="secondary"
                  busy={resending}
                  disabled={busy || leaving || resendIn > 0}
                  onClick={() => void resend()}
                >
                  {resendIn > 0
                    ? `Send a new code in ${Math.floor(resendIn / 60)}:${String(resendIn % 60).padStart(2, '0')}`
                    : 'Send a new code'}
                </Button>
                <p className="agn-hint">
                  Not in your inbox? Check spam or promotions.
                </p>
              </div>
            )}
            {challenge && (
              <Button
                variant="ghost"
                disabled={busy || leaving}
                onClick={() => {
                  setChallenge('');
                  setFactorStep(false);
                  setFactor({ method: 'authenticator', code: '' });
                  setCode('');
                  setPassword('');
                  setConfirm('');
                  setError('');
                  setResent(false);
                }}
              >
                Change my details
              </Button>
            )}
            {!signup && !forgot && !challenge && (
              <a className="agn-auth-inline-link" href="/forgot-password">
                Forgot password or need to set one?
              </a>
            )}
            <p>
              {signup ? 'Already have an account?' : 'New to GiddyDeal?'}{' '}
              <a
                className="agn-auth-inline-link"
                href={signup ? '/sign-in' : '/sign-up'}
                onClick={(event) => {
                  event.preventDefault();
                  router.push(
                    `${signup ? '/sign-in' : '/sign-up'}?${new URLSearchParams({ next: next() })}`,
                  );
                }}
              >
                {signup ? 'Sign in' : 'Create an account'}
              </a>
            </p>
            {forgot && (
              <a className="agn-auth-inline-link" href="/sign-in">
                Back to sign in
              </a>
            )}
          </BuyerStack>
        </form>
      )}
    </AuthLayout>
  );
}
