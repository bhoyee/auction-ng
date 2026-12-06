'use client';
import { useState } from 'react';
import { Check, Circle, Copy, KeyRound } from 'lucide-react';
import {
  generatePassword,
  passwordChecks,
  passwordStrength,
  passwordStrengthLabels,
} from '@auction-ng/shared/password';

// Live password rules under the sign-up and new-password fields, plus a
// "Suggest a strong password" button that fills both fields.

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
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const checks = passwordChecks(password, confirm);
  const strength = passwordStrength(password);
  // Hide the box again once the buyer types their own password instead.
  const showSuggested = suggested !== '' && suggested === password;

  function suggest() {
    const value = generatePassword((count) =>
      crypto.getRandomValues(new Uint8Array(count)),
    );
    setSuggested(value);
    setCopied('idle');
    onSuggest(value);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(suggested);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  }

  return (
    <div className="agn-password-guide">
      <ul aria-label="Password requirements">
        {checks.map((check) => (
          <li key={check.key} data-met={check.met}>
            {check.met ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Circle size={16} aria-hidden="true" />
            )}
            <span>
              {check.label}
              <span className="agn-sr-only">
                {check.met ? ' (done)' : ' (not yet)'}
              </span>
            </span>
          </li>
        ))}
        {password.length > 0 && (
          <li data-strength={strength}>
            <span className="agn-password-meter" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>Strength: {passwordStrengthLabels[strength]}</span>
          </li>
        )}
      </ul>
      {showSuggested ? (
        <div className="agn-password-suggested" role="status">
          <p>
            We filled in this password. Save it in your password manager or
            write it down somewhere safe before you continue.
          </p>
          <div>
            <code>{suggested}</code>
            <button type="button" onClick={() => void copy()}>
              <Copy size={16} aria-hidden="true" />
              {copied === 'done' ? 'Copied' : 'Copy'}
            </button>
          </div>
          {copied === 'failed' && (
            <p>Copying didn’t work here. Select the password and copy it.</p>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="agn-password-suggest"
          onClick={suggest}
          disabled={disabled}
        >
          <KeyRound size={16} aria-hidden="true" />
          Suggest a strong password
        </button>
      )}
    </div>
  );
}
