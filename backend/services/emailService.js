const mailer = require('../config/mailer');
const { defaultFrom } = mailer;
const { resolveFrontendBaseUrl, buildPasswordResetUrl } = require('../config/server');
const NotificationModel = require('../models/notificationModel');
const UserModel = require('../models/userModel');
const { redactSensitiveText, sanitizeErrorForLog } = require('../utils/logSanitizer');

/**
 * Base email layout wrapper with MSU at Naawan / CESS DocuFlow branding.
 */
function wrapHtmlLayout(title, contentHtml) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #F4F1FA; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1E1035;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #F4F1FA; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 560px; background-color: #FFFFFF; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(76, 40, 130, 0.1); border: 1px solid #E9D5FF;">
          <!-- Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #4C2882 0%, #6B21A8 100%); padding: 28px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #E9D5FF;">
                      MSU at Naawan • College of Education and Social Sciences
                    </div>
                    <div style="font-size: 22px; font-weight: 800; color: #FFFFFF; margin-top: 4px; letter-spacing: -0.02em;">
                      CESS DocuFlow
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 32px 32px 24px 32px;">
              ${contentHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #FAF5FF; padding: 20px 32px; border-top: 1px solid #F3E8FF; text-align: center; font-size: 12px; color: #6B7280; line-height: 1.5;">
              <div>This is an automated university notification from <strong>CESS DocuFlow</strong>.</div>
              <div style="margin-top: 4px;">Mindanao State University at Naawan • 9023 Naawan, Misamis Oriental, Philippines</div>
              <div style="margin-top: 6px; font-size: 11px; color: #9CA3AF;">Office of the College Secretary • Support: cessdocuflow@gmail.com</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const EmailService = {
  /**
   * PB-52: Verify SMTP connectivity and readiness
   */
  async verifySmtp() {
    if (!mailer.isConfigured) {
      console.warn('⚠️ SMTP credentials not fully configured in backend/.env');
      return false;
    }
    try {
      await mailer.transporter.verify();
      console.log('✅ Nodemailer SMTP connection verified successfully.');
      return true;
    } catch (err) {
      console.error('❌ Nodemailer SMTP verification failed:', sanitizeErrorForLog(err));
      return false;
    }
  },

  /**
   * PB-42 & PB-49: Send a raw email and record delivery status in `notification_log`.
   * Sensitive contents (passwords, OTPs, reset links, auth tokens) are automatically redacted from logs,
   * and delivery failures are safely caught so request state is never corrupted.
   */
  async sendMail({
    to,
    subject,
    html,
    text,
    recipientId,
    documentId,
    notificationType = 'Status_Update',
    secretsToRedact = [],
    logTitle = null,
    logMessage = null,
    allowRetry = true,
    eventCategory = null,
    skipCreateLog = false,
  }) {
    let resolvedRecipientId = recipientId;
    if (!resolvedRecipientId && to) {
      try {
        const u = await UserModel.findByEmail(to);
        if (u) resolvedRecipientId = u.id;
      } catch {
        // Fallback
      }
    }

    const safeLogTitle = redactSensitiveText(logTitle || subject || 'System Notification', secretsToRedact);
    const safeLogMessage = redactSensitiveText(logMessage || text || '', secretsToRedact);

    const isIsolatedMockEnv =
      process.env.NODE_ENV === 'test' &&
      String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');

    if (!mailer.isConfigured || isIsolatedMockEnv) {
      const safeErr = isIsolatedMockEnv
        ? 'SMTP delivery skipped in isolated mock test mode.'
        : 'SMTP credentials are not configured.';
      if (!isIsolatedMockEnv) {
        console.warn(`⚠️ [Nodemailer skipped - no credentials] To: ${to} | Subject: ${safeLogTitle}`);
      }
      if (resolvedRecipientId && !skipCreateLog) {
        const created = await NotificationModel.createLog({
          recipientId: resolvedRecipientId,
          documentId,
          notificationType,
          deliveryMethod: 'Email',
          title: safeLogTitle,
          message: `${safeLogMessage}\n[Delivery Error: ${safeErr}]`.trim(),
          status: 'Failed',
          sentAt: new Date().toISOString(),
        }).catch(() => null);
        if (created?.notification_id && allowRetry) {
          NotificationModel.recordEmailRetryContext(created.notification_id, {
            to,
            subject,
            text,
            html,
            recipientId: resolvedRecipientId,
            documentId,
            notificationType,
            eventCategory,
            allowRetry,
          });
        }
        return { success: false, reason: 'smtp_not_configured', error: safeErr, logId: created?.notification_id || null };
      }
      return { success: false, reason: 'smtp_not_configured', error: safeErr };
    }

    try {
      if (!to || typeof to !== 'string' || !to.includes('@')) {
        throw new Error('Invalid recipient email address.');
      }

      const info = await mailer.transporter.sendMail({
        from: defaultFrom,
        to,
        subject,
        text,
        html,
      });

      console.log(`📧 [Nodemailer sent] ID: ${info.messageId} | To: ${to} | Subject: ${safeLogTitle}`);

      // PB-42: Track successful delivery in notification log (redacted)
      let logged = null;
      if (resolvedRecipientId && !skipCreateLog) {
        logged = await NotificationModel.createLog({
          recipientId: resolvedRecipientId,
          documentId,
          notificationType,
          deliveryMethod: 'Email',
          title: safeLogTitle,
          message: safeLogMessage,
          status: 'Sent',
          sentAt: new Date().toISOString(),
        }).catch((e) => {
          console.warn('Could not record sent notification log:', sanitizeErrorForLog(e));
          return null;
        });
      }

      return { success: true, messageId: info.messageId, logId: logged?.notification_id || null };
    } catch (err) {
      const safeErrMsg = sanitizeErrorForLog(err, secretsToRedact) || 'Email delivery failed.';
      console.error(`❌ [Nodemailer error] Failed to send to ${to}:`, safeErrMsg);

      // PB-42: Track failure in notification log for Secretary auditing with safe error details
      let logged = null;
      if (resolvedRecipientId && !skipCreateLog) {
        logged = await NotificationModel.createLog({
          recipientId: resolvedRecipientId,
          documentId,
          notificationType,
          deliveryMethod: 'Email',
          title: safeLogTitle,
          message: `${safeLogMessage}\n[Delivery Error: ${safeErrMsg}]`.trim(),
          status: 'Failed',
          sentAt: new Date().toISOString(),
        }).catch(() => null);

        if (logged?.notification_id && allowRetry) {
          NotificationModel.recordEmailRetryContext(logged.notification_id, {
            to,
            subject,
            text,
            html,
            recipientId: resolvedRecipientId,
            documentId,
            notificationType,
            eventCategory,
            allowRetry,
          });
        }
      }

      return { success: false, error: safeErrMsg, logId: logged?.notification_id || null };
    }
  },

  /**
   * PB-03: Send Password Reset 6-Digit Verification Code (OTP-only, no reset hyperlinks)
   */
  async sendPasswordResetEmail({
    to,
    name = 'Valued User',
    code = '658485',
    expiresAt,
  }) {
    const formattedExpires = expiresAt
      ? new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : null;

    const expiryHtml = formattedExpires
      ? `Valid for <strong>15 minutes</strong> (until <strong>${formattedExpires}</strong>). Single-use only.`
      : `Valid for <strong>15 minutes</strong>. Single-use only.`;

    const expiryText = formattedExpires
      ? `Valid for 15 minutes (until ${formattedExpires}). Single-use only.`
      : `Valid for 15 minutes. Single-use only.`;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #1E1035;">
        Password Reset Verification Code
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        We received a request to reset your password for your institutional account (<code>${to}</code>) on <strong>CESS DocuFlow</strong>.
      </p>

      <div style="background-color: #FAF5FF; border: 1.5px dashed #A855F7; border-radius: 12px; padding: 20px; text-align: center; margin: 24px 0;">
        <div style="font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #7C3AED; margin-bottom: 6px;">
          Your 6-Digit Verification Code (OTP)
        </div>
        <div style="font-family: 'Courier New', Courier, monospace; font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #4C2882;">
          ${code}
        </div>
        <div style="font-size: 11px; color: #6B7280; margin-top: 8px;">
          ${expiryHtml}
        </div>
      </div>

      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Enter this 6-digit verification code on the <strong>CESS DocuFlow</strong> password reset screen to create your new password.
      </p>

      <div style="background-color: #FEF2F2; border-left: 4px solid #EF4444; padding: 12px 16px; border-radius: 4px; margin-top: 24px;">
        <div style="font-size: 12px; font-weight: 700; color: #991B1B;">Security Reminder</div>
        <div style="font-size: 12px; color: #7F1D1D; margin-top: 2px; line-height: 1.5;">
          If you did not request this password reset, please ignore this email or contact the College Secretary immediately. Your password has not been changed.
        </div>
      </div>
    `;

    const text = `CESS DocuFlow - Password Reset Verification Code\n\n` +
      `Hello ${name},\n\n` +
      `We received a request to reset your password for your institutional account (${to}).\n\n` +
      `YOUR 6-DIGIT VERIFICATION CODE (OTP): ${code}\n\n` +
      `${expiryText}\n` +
      `Enter this 6-digit verification code on the CESS DocuFlow password reset screen to create your new password.\n\n` +
      `If you did not request this, please ignore this email or contact the College Secretary.`;

    return this.sendMail({
      to,
      subject: '[CESS DocuFlow] Password Reset Verification Code',
      html: wrapHtmlLayout('Password Reset Verification Code', contentHtml),
      text,
      notificationType: 'Status_Update',
      secretsToRedact: [code],
      logTitle: '[CESS DocuFlow] Password Reset Verification Code ([REDACTED])',
      logMessage: `Password reset 6-digit OTP email dispatched to ${to}. Verification code redacted for security.`,
      allowRetry: false,
      eventCategory: 'system_email',
    });
  },

  /**
   * PB-02: Account Registration Submitted (Pending Secretary Verification)
   */
  async sendRegistrationQueuedEmail({ to, name = 'Applicant', requestedRole, department }) {
    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #1E1035;">
        Registration Received
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Thank you for registering with <strong>CESS DocuFlow</strong>. Your application details have been received and queued for manual verification:
      </p>

      <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px;">
        <tr>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; font-weight: 600; color: #4B5563; width: 40%;">Institutional Email:</td>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; color: #1E1035;"><code>${to}</code></td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; font-weight: 600; color: #4B5563;">Requested Role:</td>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; color: #1E1035; text-transform: capitalize;">${requestedRole}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; font-weight: 600; color: #4B5563;">Department / Program:</td>
          <td style="padding: 8px 12px; border-bottom: 1px solid #F3E8FF; color: #1E1035;">${department || 'CESS'}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; font-weight: 600; color: #4B5563;">Status:</td>
          <td style="padding: 8px 12px; color: #D97706; font-weight: 700;">Pending Secretary Approval</td>
        </tr>
      </table>

      <p style="margin: 16px 0; font-size: 13px; line-height: 1.6; color: #4B5563;">
        Because your email was not yet on the pre-loaded semester whitelist, College Secretary <strong>Ms. Carmela Ortiz</strong> will review your enrollment or employment credentials. You will receive an approval email once your account is active.
      </p>
    `;

    return this.sendMail({
      to,
      subject: `[CESS DocuFlow] Registration Received — Pending Verification`,
      html: wrapHtmlLayout('Registration Received', contentHtml),
      text: `Hello ${name},\n\nYour registration request for CESS DocuFlow (${to}) has been received and is pending verification with the College Secretary.\n\nRole: ${requestedRole}\nDepartment: ${department}\n\nYou will receive a notification once approved.`,
      notificationType: 'Status_Update',
    });
  },

  /**
   * PB-02: Account Verified & Activated Email
   */
  async sendAccountActivatedEmail({ to, name = 'University Member', role, department, frontendUrl }) {
    const signInUrl = `${resolveFrontendBaseUrl({ origin: frontendUrl })}/sign-in`;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #047857;">
        🎉 Account Activated!
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Great news! Your account on <strong>CESS DocuFlow</strong> has been verified and activated.
      </p>

      <div style="background-color: #ECFDF5; border: 1px solid #A7F3D0; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 13px; font-weight: 700; color: #065F46;">Verified Credentials:</div>
        <div style="font-size: 13px; color: #047857; margin-top: 4px;">
          • Email: <strong>${to}</strong><br>
          • Role: <strong style="text-transform: capitalize;">${role}</strong><br>
          • Department: <strong>${department || 'CESS'}</strong>
        </div>
      </div>

      <div style="text-align: center; margin: 24px 0;">
        <a href="${signInUrl}" style="display: inline-block; background: linear-gradient(135deg, #059669 0%, #047857 100%); color: #FFFFFF; font-size: 14px; font-weight: 700; text-decoration: none; padding: 12px 28px; border-radius: 9999px; box-shadow: 0 4px 12px rgba(5, 150, 105, 0.35);">
          Sign In to DocuFlow
        </a>
      </div>
    `;

    return this.sendMail({
      to,
      subject: `[CESS DocuFlow] Account Verified & Activated — Welcome!`,
      html: wrapHtmlLayout('Account Activated', contentHtml),
      text: `Hello ${name},\n\nYour CESS DocuFlow account (${to}) has been verified and activated!\n\nRole: ${role}\nDepartment: ${department}\n\nSign in at: ${signInUrl}`,
      notificationType: 'Status_Update',
    });
  },

  /**
   * PB-43: Account Created by College Secretary (Admin Provisioning Onboarding Email)
   * Guides the user on how to claim/set their password via Create Account or Forgot Password (OTP).
   * Never includes or logs plaintext passwords (PB-03).
   */
  async sendAccountCreatedByAdminEmail({
    to,
    name = 'University Member',
    role,
    department,
    requiresPasswordSetup = true,
    frontendUrl,
  }) {
    const signInUrl = `${resolveFrontendBaseUrl({ origin: frontendUrl })}/sign-in`;
    const setupStepsHtml = requiresPasswordSetup
      ? `
      <div style="background-color: #FAF5FF; border: 1px solid #DDD6FE; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 13px; font-weight: 700; color: #5B21B6;">How to Set Your Password &amp; Sign In:</div>
        <ol style="font-size: 13px; color: #4C1D95; margin: 8px 0 0 0; padding-left: 18px; line-height: 1.6;">
          <li>Open <strong>CESS DocuFlow</strong> and select <strong>Create Account</strong> using <code>${to}</code> to set your own password and activate immediately, <strong>or</strong></li>
          <li>Click <strong>Forgot Password</strong> on the Sign-In page to receive a 6-digit verification code (OTP) and set a new password.</li>
        </ol>
      </div>`
      : `
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Your account is active and ready to use. Sign in with your institutional email and the password set during provisioning (or use <strong>Forgot Password</strong> anytime to set a new password).
      </p>`;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #047857;">
        Your CESS DocuFlow Account Is Ready
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        The College Secretary has created and verified your institutional account on <strong>CESS DocuFlow</strong>.
      </p>

      <div style="background-color: #ECFDF5; border: 1px solid #A7F3D0; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 13px; font-weight: 700; color: #065F46;">Account Details:</div>
        <div style="font-size: 13px; color: #047857; margin-top: 4px;">
          • Email: <strong>${to}</strong><br>
          • Assigned Role: <strong>${role || 'University Member'}</strong><br>
          • Department / Unit: <strong>${department || 'CESS'}</strong>
        </div>
      </div>

      ${setupStepsHtml}

      <div style="text-align: center; margin: 24px 0;">
        <a href="${signInUrl}" style="display: inline-block; background: linear-gradient(135deg, #4C2882 0%, #3B1D6A 100%); color: #FFFFFF; font-size: 14px; font-weight: 700; text-decoration: none; padding: 12px 28px; border-radius: 9999px; box-shadow: 0 4px 12px rgba(76, 40, 130, 0.35);">
          Open CESS DocuFlow
        </a>
      </div>
    `;

    const text = requiresPasswordSetup
      ? `Hello ${name},\n\nThe College Secretary has created and verified your CESS DocuFlow account (${to}).\n\nRole: ${role}\nDepartment: ${department}\n\nTo set your password and sign in:\n1. Open ${signInUrl} and select Create Account using ${to} to set your own password immediately, OR\n2. Click Forgot Password on the Sign-In page to receive a 6-digit OTP code and create your password.`
      : `Hello ${name},\n\nThe College Secretary has created and verified your CESS DocuFlow account (${to}).\n\nRole: ${role}\nDepartment: ${department}\n\nSign in at: ${signInUrl}`;

    return this.sendMail({
      to,
      subject: '[CESS DocuFlow] Your Institutional Account Has Been Created',
      html: wrapHtmlLayout('Account Created', contentHtml),
      text,
      notificationType: 'Status_Update',
      eventCategory: 'system_email',
    });
  },

  /**
   * PB-02: Account Registration Rejected Notification
   */
  async sendRegistrationRejectedEmail({ to, name = 'Applicant', reason }) {
    const reasonText = reason || 'Your application credentials could not be verified against institutional masterlists.';

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #B91C1C;">
        Registration Update
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Thank you for submitting your application to <strong>CESS DocuFlow</strong>. Following review by the College Secretary, your registration request could not be approved at this time:
      </p>

      <div style="background-color: #FEF2F2; border-left: 4px solid #EF4444; border-radius: 6px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 12px; font-weight: 700; color: #991B1B; text-transform: uppercase;">Secretary Reason:</div>
        <div style="font-size: 13px; color: #7F1D1D; margin-top: 4px; line-height: 1.5;">
          ${reasonText}
        </div>
      </div>

      <p style="font-size: 13px; color: #4B5563; line-height: 1.6;">
        If you believe this is an error or need assistance, please visit the <strong>College Secretary's Office (CESS Building)</strong> with your student ID or appointment papers.
      </p>
    `;

    return this.sendMail({
      to,
      subject: `[CESS DocuFlow] Update on Your Account Registration Request`,
      html: wrapHtmlLayout('Registration Notice', contentHtml),
      text: `Hello ${name},\n\nYour registration request for CESS DocuFlow (${to}) was not approved.\n\nReason: ${reasonText}\n\nPlease contact the College Secretary's Office for inquiries.`,
      notificationType: 'Reject_Alert',
    });
  },

  /**
   * PB-03: Password Changed Security Alert
   */
  async sendPasswordChangedAlert({ to, name = 'User' }) {
    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #1E1035;">
        Account Security Alert: Password Changed
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        The password for your CESS DocuFlow account (<code>${to}</code>) was successfully updated on <strong>${new Date().toLocaleString()}</strong>.
      </p>

      <div style="background-color: #FEF3C7; border-left: 4px solid #F59E0B; padding: 12px 16px; border-radius: 4px; margin: 20px 0;">
        <div style="font-size: 12px; font-weight: 700; color: #92400E;">Did not make this change?</div>
        <div style="font-size: 12px; color: #78350F; margin-top: 2px; line-height: 1.5;">
          If you did not perform this action, please reset your password immediately using the university recovery flow and notify the College Secretary.
        </div>
      </div>
    `;

    return this.sendMail({
      to,
      subject: `[CESS DocuFlow Security Alert] Your Password Was Changed`,
      html: wrapHtmlLayout('Security Alert: Password Changed', contentHtml),
      text: `Hello ${name},\n\nThe password for your CESS DocuFlow account (${to}) was changed on ${new Date().toLocaleString()}.\n\nIf you did not make this change, please reset your password immediately.`,
      notificationType: 'Status_Update',
    });
  },

  /**
   * PB-17: Document Request Submitted & Control Number Assigned Confirmation
   */
  async sendSubmissionConfirmationEmail({ to, name = 'Requester', controlNumber, title, documentType, documentId, recipientId, frontendUrl }) {
    const trackUrl = `${resolveFrontendBaseUrl({ origin: frontendUrl })}/app/my-documents`;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #1E1035;">
        Request Submitted: ${controlNumber}
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Your document request has been submitted to <strong>CESS DocuFlow</strong> and assigned an official tracking control number.
      </p>

      <div style="background-color: #F5F3FA; border: 1.5px solid #DDD6FE; border-radius: 12px; padding: 20px; margin: 20px 0;">
        <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #7C3AED;">Official Control Number</div>
        <div style="font-family: monospace; font-size: 22px; font-weight: 800; color: #4C2882; margin: 4px 0 12px 0;">
          ${controlNumber}
        </div>
        <div style="font-size: 13px; color: #4B5563; line-height: 1.5;">
          • <strong>Title:</strong> ${title}<br>
          • <strong>Type:</strong> ${documentType || 'Administrative Request'}<br>
          • <strong>Current Status:</strong> <span style="color: #6B21A8; font-weight: 700;">Submitted (Queued for College Secretary Verification)</span>
        </div>
      </div>

      <div style="text-align: center; margin: 24px 0;">
        <a href="${trackUrl}" style="display: inline-block; background: linear-gradient(135deg, #7C3AED 0%, #6B21A8 100%); color: #FFFFFF; font-size: 14px; font-weight: 700; text-decoration: none; padding: 12px 28px; border-radius: 9999px; box-shadow: 0 4px 12px rgba(124, 58, 237, 0.35);">
          View Request Details
        </a>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Status_Update',
      subject: `[CESS DocuFlow] Request Submitted — ${controlNumber}`,
      html: wrapHtmlLayout('Submission Confirmation', contentHtml),
      text: `Hello ${name},\n\nYour request has been submitted to CESS DocuFlow.\n\nControl Number: ${controlNumber}\nTitle: ${title}\nStatus: Submitted\n\nTrack your document at: ${trackUrl}`,
    });
  },

  /**
   * PB-22: Document Returned for Revision Notification
   */
  async sendReturnForRevisionEmail({ to, name = 'Requester', controlNumber, title, returnedByOffice, remarks, documentId, recipientId, frontendUrl }) {
    const editUrl = `${resolveFrontendBaseUrl({ origin: frontendUrl })}/app/my-documents`;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #D97706;">
        Action Needed: Request Returned for Revision
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Your document request <strong>${controlNumber}</strong> (${title}) was returned for revision by <strong>${returnedByOffice || 'Reviewing Office'}</strong>.
      </p>

      <div style="background-color: #FFFBEB; border-left: 4px solid #F59E0B; padding: 16px; border-radius: 6px; margin: 20px 0;">
        <div style="font-size: 12px; font-weight: 700; color: #92400E; text-transform: uppercase;">Revision Remarks:</div>
        <div style="font-size: 13px; color: #78350F; margin-top: 4px; line-height: 1.5;">
          ${remarks || 'Please review requirements and resubmit corrected files.'}
        </div>
      </div>

      <div style="text-align: center; margin: 24px 0;">
        <a href="${editUrl}" style="display: inline-block; background: linear-gradient(135deg, #D97706 0%, #B45309 100%); color: #FFFFFF; font-size: 14px; font-weight: 700; text-decoration: none; padding: 12px 28px; border-radius: 9999px; box-shadow: 0 4px 12px rgba(217, 119, 6, 0.35);">
          Resubmit Revision
        </a>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Return_Alert',
      subject: `[Action Required] Request Returned for Revision: ${controlNumber}`,
      html: wrapHtmlLayout('Revision Needed', contentHtml),
      text: `Hello ${name},\n\nYour request ${controlNumber} was returned for revision by ${returnedByOffice}.\n\nRemarks: ${remarks}\n\nPlease resubmit at: ${editUrl}`,
    });
  },

  /**
   * PB-23: Document Disapproved / Rejected Notification
   */
  async sendDocumentRejectedEmail({ to, name = 'Requester', controlNumber, title, rejectedByOffice, remarks, documentId, recipientId }) {
    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #B91C1C;">
        Request Rejected / Disapproved
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Your document request <strong>${controlNumber}</strong> (${title}) was disapproved by <strong>${rejectedByOffice || 'Reviewing Office'}</strong>.
      </p>

      <div style="background-color: #FEF2F2; border-left: 4px solid #EF4444; padding: 16px; border-radius: 6px; margin: 20px 0;">
        <div style="font-size: 12px; font-weight: 700; color: #991B1B; text-transform: uppercase;">Disapproval Reason:</div>
        <div style="font-size: 13px; color: #7F1D1D; margin-top: 4px; line-height: 1.5;">
          ${remarks || 'Request cannot proceed due to policy non-compliance.'}
        </div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Reject_Alert',
      subject: `[CESS DocuFlow] Request Disapproved: ${controlNumber}`,
      html: wrapHtmlLayout('Request Disapproved', contentHtml),
      text: `Hello ${name},\n\nYour request ${controlNumber} was disapproved by ${rejectedByOffice}.\n\nReason: ${remarks}`,
    });
  },

  /**
   * PB-24: Document Ready for Release Notification
   */
  async sendReadyForReleaseEmail({ to, name = 'Requester', controlNumber, title, releaseOffice, documentId, recipientId }) {
    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #047857;">
        🎉 Document Ready for Release!
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Great news! All endorsements and approvals for your request <strong>${controlNumber}</strong> (${title}) have been completed.
      </p>

      <div style="background-color: #ECFDF5; border: 1px solid #A7F3D0; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 13px; font-weight: 700; color: #065F46;">Release Details:</div>
        <div style="font-size: 13px; color: #047857; margin-top: 4px; line-height: 1.5;">
          • Control Number: <strong>${controlNumber}</strong><br>
          • Release Location: <strong>${releaseOffice || "College Secretary's Office"}</strong><br>
          • Status: <strong>Ready for Release</strong>
        </div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Release_Alert',
      subject: `[CESS DocuFlow] Document Ready for Release: ${controlNumber}`,
      html: wrapHtmlLayout('Ready for Release', contentHtml),
      text: `Hello ${name},\n\nYour document request ${controlNumber} is approved and ready for release at ${releaseOffice}.\n\nStatus: Ready for Release`,
    });
  },

  /**
   * PB-46: Automated Pending-Review Follow-Up Reminder Email to Holding Office / Reviewer
   */
  async sendPendingReminderEmail({
    to,
    name = 'Reviewer',
    controlNumber,
    title,
    currentOffice,
    daysWaiting,
    thresholdDays = 3,
    isEscalated = false,
    documentId,
    recipientId,
  }) {
    const urgencyLabel = isEscalated ? 'Overdue Escalation Reminder' : 'Pending Review Follow-Up Reminder';
    const badgeColor = isEscalated ? '#B91C1C' : '#D97706';
    const bgTint = isEscalated ? '#FEF2F2' : '#FFFBEB';
    const borderTint = isEscalated ? '#FECACA' : '#FDE68A';

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: ${badgeColor};">
        ${urgencyLabel}
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Document request <strong>${controlNumber}</strong> (${title}) has remained pending at <strong>${currentOffice}</strong> for <strong>${daysWaiting} day(s)</strong> (threshold: ${thresholdDays} day(s)).
      </p>
      <div style="background-color: ${bgTint}; border: 1px solid ${borderTint}; border-radius: 12px; padding: 16px; margin: 20px 0;">
        <div style="font-size: 13px; font-weight: 700; color: ${badgeColor};">Follow-Up Summary:</div>
        <div style="font-size: 13px; color: #374151; margin-top: 6px; line-height: 1.5;">
          • Control Number: <strong>${controlNumber}</strong><br>
          • Document Title: <strong>${title}</strong><br>
          • Current Office: <strong>${currentOffice}</strong><br>
          • Days Waiting: <strong>${daysWaiting} day(s)</strong>
        </div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Reminder_3_Days',
      subject: `[CESS DocuFlow] ${urgencyLabel}: ${controlNumber} (${daysWaiting}d pending)`,
      html: wrapHtmlLayout(urgencyLabel, contentHtml),
      text: `Hello ${name},\n\nAutomated follow-up: Document ${controlNumber} (${title}) has been pending at ${currentOffice} for ${daysWaiting} day(s) (configured threshold: ${thresholdDays} day(s)). Please review when available.`,
      eventCategory: 'workflow',
    });
  },

  /**
   * PB-46: Optional Requester Status Reminder Email when Follow-Up Rule Triggers
   */
  async sendRequesterFollowUpUpdateEmail({
    to,
    name = 'Requester',
    controlNumber,
    title,
    currentOffice,
    daysWaiting,
    documentId,
    recipientId,
  }) {
    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #4C2882;">
        Automated Follow-Up Sent
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        An automated follow-up reminder has been triggered for your request <strong>${controlNumber}</strong> (${title}), currently with <strong>${currentOffice}</strong> (${daysWaiting} day(s) in stage).
      </p>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Reminder_3_Days',
      subject: `[CESS DocuFlow] Follow-Up Triggered for Request ${controlNumber}`,
      html: wrapHtmlLayout('Follow-Up Update', contentHtml),
      text: `Hello ${name},\n\nAn automated follow-up reminder was issued for your request ${controlNumber} (${title}), currently at ${currentOffice} for ${daysWaiting} day(s).`,
      eventCategory: 'workflow',
    });
  },

  /**
   * PB-41 / Notices & Announcements Delivery Email
   */
  async sendNoticeAnnouncementEmail({
    to,
    name = 'University Member',
    title,
    summary = '',
    content = '',
    kind = 'notice',
    category = null,
    postedByOffice = 'College Secretary',
    fileName = null,
    fileNames = null,
    recipientId = null,
  }) {
    const customCategory = String(category || '').replace(/[<>]/g, '').trim();
    const kindLabel =
      customCategory || (kind === 'minutes' ? 'Meeting Minutes' : 'Official Notice / Announcement');
    const bodyText = summary || content || 'A new college notice has been published in CESS DocuFlow.';
    const safeTitle = String(title || 'CESS DocuFlow Notice').replace(/[<>]/g, '');
    const safeSummary = String(bodyText).replace(/[<>]/g, '');
    const safeOffice = String(postedByOffice || 'College Secretary').replace(/[<>]/g, '');

    const normalizedFiles = Array.isArray(fileNames)
      ? fileNames.map((f) => String(f || '').replace(/[<>]/g, '').trim()).filter(Boolean)
      : [];
    if (normalizedFiles.length === 0 && fileName) {
      const single = String(fileName).replace(/[<>]/g, '').trim();
      if (single) normalizedFiles.push(single);
    }

    const attachmentLabel =
      normalizedFiles.length > 1
        ? `Attachments (${normalizedFiles.length}): ${normalizedFiles.join(', ')}`
        : normalizedFiles.length === 1
          ? `Attachment: ${normalizedFiles[0]}`
          : null;

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #4C2882;">
        ${kindLabel}: ${safeTitle}
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        The <strong>${safeOffice}</strong> has published a new ${kindLabel.toLowerCase()} for you on CESS DocuFlow.
      </p>
      <div style="background-color: #F5F3FF; border-left: 4px solid #6D28D9; padding: 16px; border-radius: 6px; margin: 20px 0;">
        <div style="font-size: 13px; color: #1F2937; line-height: 1.6; white-space: pre-line;">${safeSummary}</div>
        ${attachmentLabel ? `<div style="margin-top: 10px; font-size: 12px; color: #5B21B6; font-weight: 600;">${attachmentLabel} (sign in to CESS DocuFlow to preview or download)</div>` : ''}
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId: null,
      notificationType: 'Notice_Minutes_Alert',
      subject: `[CESS DocuFlow] ${kindLabel}: ${safeTitle}`,
      html: wrapHtmlLayout(kindLabel, contentHtml),
      text: `Hello ${name},\n\n${safeOffice} published a new ${kindLabel}: ${safeTitle}\n\n${bodyText}${attachmentLabel ? `\n\n${attachmentLabel}` : ''}\n\nSign in to CESS DocuFlow to view full details.`,
      eventCategory: 'announcement',
    });
  },

  /**
   * Student Consultation Request & Response Alert Email
   */
  async sendConsultationNotificationEmail({
    to,
    name = 'University Member',
    actorName = 'CESS Member',
    title = 'Consultation Update',
    message = '',
    statusLabel = 'Awaiting response',
    isReply = false,
    recipientId = null,
  }) {
    const safeTitle = String(title || 'Consultation Update').replace(/[<>]/g, '');
    const safeActor = String(actorName || 'CESS Member').replace(/[<>]/g, '');
    const safeMessage = String(message || '').replace(/[<>]/g, '');
    const safeStatus = String(statusLabel || 'Awaiting response').replace(/[<>]/g, '');

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #4C2882;">
        ${safeTitle}
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        ${isReply
          ? `<strong>${safeActor}</strong> sent an update on your consultation request (Status: <strong>${safeStatus}</strong>).`
          : `<strong>${safeActor}</strong> submitted a new consultation request assigned to you on CESS DocuFlow.`}
      </p>
      <div style="background-color: #F5F3FF; border-left: 4px solid #6D28D9; padding: 16px; border-radius: 6px; margin: 20px 0;">
        <div style="font-size: 13px; color: #1F2937; line-height: 1.6; white-space: pre-line;">${safeMessage}</div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId: null,
      notificationType: 'Status_Update',
      subject: `[CESS DocuFlow] ${safeTitle}`,
      html: wrapHtmlLayout('Student Consultation', contentHtml),
      text: `Hello ${name},\n\n${safeTitle}\nStatus: ${safeStatus}\n\n${message}\n\nSign in to CESS DocuFlow to view or respond.`,
      eventCategory: 'consultation',
    });
  },

  /**
   * Document Workflow Action Alert Email (Secretary new submission / resubmission / next reviewing office handoff)
   */
  async sendWorkflowActionAlertEmail({
    to,
    name = 'Reviewing Officer',
    title = 'Document Action Required',
    message = '',
    controlNumber = '',
    documentTitle = '',
    officeName = 'College Secretary',
    actionLabel = 'Review Document',
    documentId = null,
    recipientId = null,
  }) {
    const safeTitle = String(title || 'Document Action Required').replace(/[<>]/g, '');
    const safeMsg = String(message || '').replace(/[<>]/g, '');
    const safeCtrl = String(controlNumber || '').replace(/[<>]/g, '');
    const safeDocTitle = String(documentTitle || '').replace(/[<>]/g, '');
    const safeOffice = String(officeName || 'College Secretary').replace(/[<>]/g, '');
    const safeAction = String(actionLabel || 'Review Document').replace(/[<>]/g, '');

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #4C2882;">
        ${safeTitle}
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        A document request requires attention in the <strong>${safeOffice}</strong> queue (${safeAction}).
      </p>
      <div style="background-color: #F5F3FF; border-left: 4px solid #6D28D9; padding: 16px; border-radius: 6px; margin: 20px 0;">
        ${safeCtrl ? `<div style="font-size: 13px; color: #4B5563; margin-bottom: 4px;"><strong>Control Number:</strong> ${safeCtrl}</div>` : ''}
        ${safeDocTitle ? `<div style="font-size: 13px; color: #4B5563; margin-bottom: 8px;"><strong>Document:</strong> ${safeDocTitle}</div>` : ''}
        <div style="font-size: 13px; color: #1F2937; line-height: 1.6;">${safeMsg}</div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Status_Update',
      subject: `[CESS DocuFlow] ${safeTitle}`,
      html: wrapHtmlLayout('Workflow Action Required', contentHtml),
      text: `Hello ${name},\n\n${safeTitle}\n${safeCtrl ? `Control Number: ${safeCtrl}\n` : ''}${safeDocTitle ? `Document: ${safeDocTitle}\n` : ''}\n${message}\n\nSign in to CESS DocuFlow to act on this document.`,
      eventCategory: 'workflow_handoff',
    });
  },

  /**
   * Document Officially Released Confirmation Email (PB-33)
   */
  async sendDocumentReleasedEmail({
    to,
    name = 'Requester',
    controlNumber = '',
    title = '',
    receivedBy = '',
    documentId = null,
    recipientId = null,
  }) {
    const safeCtrl = String(controlNumber || '').replace(/[<>]/g, '');
    const safeDocTitle = String(title || 'Document Request').replace(/[<>]/g, '');
    const safeReceiver = String(receivedBy || name).replace(/[<>]/g, '');

    const contentHtml = `
      <h2 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 700; color: #059669;">
        Document Officially Released
      </h2>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #4B5563;">
        Hello <strong>${name}</strong>,<br>
        Your document request has been officially released by the Office of the College Secretary.
      </p>
      <div style="background-color: #ECFDF5; border-left: 4px solid #10B981; padding: 16px; border-radius: 6px; margin: 20px 0;">
        <div style="font-size: 13px; color: #065F46; margin-bottom: 4px;"><strong>Control Number:</strong> ${safeCtrl}</div>
        <div style="font-size: 13px; color: #065F46; margin-bottom: 4px;"><strong>Document:</strong> ${safeDocTitle}</div>
        <div style="font-size: 13px; color: #065F46;"><strong>Received By:</strong> ${safeReceiver}</div>
      </div>
    `;

    return this.sendMail({
      to,
      recipientId,
      documentId,
      notificationType: 'Release_Alert',
      subject: `[CESS DocuFlow] Document Released: ${safeCtrl}`,
      html: wrapHtmlLayout('Document Released', contentHtml),
      text: `Hello ${name},\n\nYour document (${safeCtrl}: ${safeDocTitle}) was officially released to ${safeReceiver}. Thank you for using CESS DocuFlow.`,
      eventCategory: 'document_released',
    });
  },
};

module.exports = EmailService;
