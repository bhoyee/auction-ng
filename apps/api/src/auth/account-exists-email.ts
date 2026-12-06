import { EMAIL_BRAND_HEADER } from '../email/branding';

// Sent instead of a sign-up code when the email already has a buyer account.
// The sign-up screen looks the same either way, so nobody can use it to learn
// who is registered; only the owner of the inbox finds out.

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );

export function accountExistsEmail(origin: string) {
  const base = origin.replace(/\/+$/, '');
  const signIn = `${base}/sign-in`;
  const reset = `${base}/forgot-password`;
  const heading = 'You already have a GiddyDeal account';
  const copy =
    'Someone, probably you, tried to create a new account with this email. You already have one, so we didn’t create another.';
  const ignore =
    'If this wasn’t you, you can ignore this email. Your account has not changed.';
  return {
    Subject: heading,
    Text: `${heading}\n\n${copy}\n\nSign in: ${signIn}\nForgot your password? Reset it: ${reset}\n\n${ignore}`,
    HTML: `<!doctype html><html lang="en"><body style="margin:0;background:#F5F6F8;color:#151A30;font-family:'Schibsted Grotesk',Arial,sans-serif"><table role="presentation" width="100%" style="padding:24px 16px"><tr><td align="center"><table role="presentation" style="width:100%;max-width:560px;background:#fff;border:1px solid #E3E6EC;border-radius:12px"><tr><td>${EMAIL_BRAND_HEADER}</td></tr><tr><td style="padding:28px"><h1 style="font-size:26px;line-height:1.3">${heading}</h1><p style="font-size:16px;line-height:1.7">${escape(copy)}</p><p style="margin:28px 0"><a href="${escape(signIn)}" style="display:inline-block;background:#1C2A6B;color:white;border-radius:8px;padding:15px 24px;text-decoration:none;font-weight:700">Sign in</a></p><p style="font-size:16px;line-height:1.7">Forgot your password? <a href="${escape(reset)}" style="color:#1C2A6B">Reset it here</a>.</p><p style="font-size:13px;line-height:1.6;color:#556074">${escape(ignore)}</p></td></tr></table></td></tr></table></body></html>`,
  };
}
