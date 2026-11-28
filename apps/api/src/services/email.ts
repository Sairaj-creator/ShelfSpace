import { getWebUrl } from '../lib/url';

import { getWebUrl } from '../lib/url';

export class EmailService {
  static async sendVerificationEmail(email: string, token: string): Promise<void> {
    try {
      console.log(`[Email Service] Verification link sent to ${email}: /verify-email?token=${token}`);
    } catch (err) {
      console.error(`[Email Service Failure] Failed to send verification email to ${email}`, err);
    }
  }

  static async sendInviteEmail(email: string, token: string): Promise<void> {
    try {
      console.log(`[Email Service] Staff invite sent to ${email}: /signup?invite=${token}`);
    } catch (err) {
      console.error(`[Email Service Failure] Failed to send invite email to ${email}`, err);
    }
  }

  static async sendPasswordResetEmail(email: string, token: string): Promise<void> {
    try {
      console.log(`[Email Service] Password reset link sent to ${email}: /reset-password?token=${token}`);
    } catch (err) {
      console.error(`[Email Service Failure] Failed to send password reset email to ${email}`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Transactional email used by the background worker ("sendEmail" job).
//   RESEND_API_KEY  -> deliver through Resend (https://resend.com)
//   EMAIL_FROM      -> e.g. "ShelfSpace <noreply@yourdomain.com>"
//   APP_URL         -> public base URL of the web app, used to build links
// Without RESEND_API_KEY the message (and its link) is logged instead, which is
// what local development and the test-suite use.
// ---------------------------------------------------------------------------
export interface EmailJob {
  to: string;
  subject: string;
  template?: string;
  token?: string;
}

export function buildEmailContent(job: EmailJob): { text: string; html: string } {
  const base = getWebUrl();
  let intro = job.subject;
  let link: string | null = null;
  switch (job.template) {
    case 'verify_email':
      intro = 'Welcome to ShelfSpace! Please confirm your email address to activate your account.';
      link = `${base}/verify-email?token=${encodeURIComponent(job.token || '')}`;
      break;
    case 'password_reset':
      intro = 'We received a request to reset your ShelfSpace password. This link expires in 15 minutes.';
      link = `${base}/reset-password?token=${encodeURIComponent(job.token || '')}`;
      break;
    case 'invite':
      intro = 'You have been invited to join a ShelfSpace organization. Use the link below to set your password.';
      link = `${base}/signup?invite=${encodeURIComponent(job.token || '')}`;
      break;
    case 'email_verified':
      intro = 'Your email address has been verified. You can now log in.';
      link = `${base}/login`;
      break;
    case 'invite_accepted':
      intro = 'Your ShelfSpace account is ready.';
      link = `${base}/login`;
      break;
    case 'password_reset_success':
      intro = 'Your password was changed. If this was not you, reset it again right away.';
      link = `${base}/login`;
      break;
    case 'account_exists':
      intro = 'Someone tried to sign up with this email, but an account already exists. You can log in or reset your password.';
      link = `${base}/login`;
      break;
  }
  const text = link ? `${intro}

${link}
` : `${intro}
`;
  const html = `<p>${intro}</p>${link ? `<p><a href="${link}">${link}</a></p>` : ''}`;
  return { text, html };
}

export async function deliverEmail(job: EmailJob): Promise<void> {
  const { text, html } = buildEmailContent(job);
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[Email] (not sent: RESEND_API_KEY unset) to=${job.to} subject="${job.subject}"
${text}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || 'ShelfSpace <onboarding@resend.dev>',
      to: [job.to],
      subject: job.subject,
      text,
      html,
    }),
  });
  if (!res.ok) {
    throw new Error(`Email provider responded with HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
