/**
 * Lightweight transactional HTML & plain-text email layout primitives.
 *
 * Deliverability design:
 * - Zero hidden text (`display: none`, zero-width joiner padding, or `mso-hide` blocks)
 * - Clean light-surface single-column table structure without heavy dark banners or VML shapes
 * - Single primary action link/button or single highlighted code per message
 * - Consistent footer notice helping recipients move legitimate messages out of Spam/Junk
 */

export const SPAM_FILTER_EMAIL_NOTE =
  "Can't find this email? Check your spam or junk folder and mark it Not spam.";

export const DEFAULT_EMAIL_SENDER_NAME = 'Alliance Childcare Support';

export function escapeOutlookHtml(raw?: string | null): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Derives a readable plain-text alternative from an HTML email body so every
 * transactional message dispatched via MailApp, SMTP, or Resend includes a
 * matching multipart plain-text part.
 */
export function htmlToPlainText(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h1|h2|h3|h4|li)>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&rarr;/gi, '->')
    .replace(/&bull;/gi, '-')
    .replace(/&middot;/gi, '|')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface OutlookCardShellInput {
  headerBgHex?: string;
  accentHex?: string;
  categoryBadge?: string;
  subtitle: string;
  preheaderText?: string;
  greetingLine: string;
  introHtml: string;
  metadataStripHtml?: string;
  bodySectionsHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  ctaColorHex?: string;
  ctaWidthPx?: number;
  footerNoteHtml: string;
}

export function renderOutlookButtonHtml({
  url,
  label,
  bgHex = '#0f766e',
}: {
  url: string;
  label: string;
  bgHex?: string;
  widthPx?: number;
}): string {
  const safeUrl = escapeOutlookHtml(url);
  const safeLabel = escapeOutlookHtml(label);
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin: 20px 0 8px 0;">
      <tr>
        <td align="left" style="font-family: Arial, Helvetica, sans-serif;">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="background-color: ${bgHex}; border-radius: 6px; color: #ffffff; display: inline-block; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: bold; line-height: 42px; padding: 0 22px; text-align: center; text-decoration: none;">
            ${safeLabel}
          </a>
        </td>
      </tr>
    </table>
  `;
}

export function renderOutlookMetadataStripHtml({
  roleLabel,
  recipientEmail,
  scopeBadgeText,
  organization,
}: {
  roleLabel: string;
  recipientEmail: string;
  scopeBadgeText: string;
  organization?: string;
  badgeBgHex?: string;
  badgeTextHex?: string;
  borderHex?: string;
}): string {
  const safeRole = escapeOutlookHtml(roleLabel);
  const safeEmail = escapeOutlookHtml(recipientEmail);
  const safeScope = escapeOutlookHtml(scopeBadgeText);
  const safeOrg = organization?.trim() ? escapeOutlookHtml(organization.trim()) : '';

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f8fafc" style="width: 100%; background-color: #f8fafc; border: 1px solid #cbd5e1; margin-bottom: 16px;">
      <tr>
        <td style="padding: 12px 14px; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 1.5; color: #1e293b;">
          <strong>Role:</strong> ${safeRole}<br />
          <strong>Scope:</strong> ${safeScope}<br />
          <strong>Email:</strong> ${safeEmail}
          ${safeOrg ? `<br /><strong>Organization:</strong> ${safeOrg}` : ''}
        </td>
      </tr>
    </table>
  `;
}

export function renderOutlookCodeBoxHtml({
  label,
  code,
  captionHtml,
  bgHex = '#f8fafc',
  borderHex = '#cbd5e1',
  accentBarHex = '#0f766e',
  codeColorHex = '#0f172a',
  fontSizePx = 26,
  letterSpacingEm = '0.14em',
}: {
  label: string;
  code: string;
  captionHtml?: string;
  bgHex?: string;
  borderHex?: string;
  accentBarHex?: string;
  codeColorHex?: string;
  fontSizePx?: number;
  letterSpacingEm?: string;
}): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${bgHex}" style="width: 100%; background-color: ${bgHex}; border: 1px solid ${borderHex}; margin-bottom: 16px;">
      <tr>
        <td align="center" style="padding: 16px 18px; font-family: Arial, Helvetica, sans-serif;">
          <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: bold; color: ${accentBarHex};">
            ${escapeOutlookHtml(label)}
          </p>
          <p style="margin: 0; padding: 8px 16px; background-color: #ffffff; border: 1px solid ${borderHex}; display: inline-block; font-family: Consolas, 'Courier New', monospace; font-size: ${fontSizePx}px; font-weight: bold; letter-spacing: ${letterSpacingEm}; color: ${codeColorHex}; word-break: break-all;">
            ${escapeOutlookHtml(code)}
          </p>
          ${
            captionHtml
              ? `<p style="margin: 10px 0 0 0; font-size: 12.5px; line-height: 1.5; color: #334155;">${captionHtml}</p>`
              : ''
          }
        </td>
      </tr>
    </table>
  `;
}

export function renderOutlookInfoTableHtml(
  rows: Array<{ label: string; valueHtml: string; valueColorHex?: string }>
): string {
  const rowsHtml = rows
    .map((row, idx) => {
      const borderStyle = idx === rows.length - 1 ? '' : 'border-bottom: 1px solid #e2e8f0;';
      const valColor = row.valueColorHex || '#0f172a';
      return `
        <tr>
          <td width="38%" valign="top" style="padding: 8px 10px; ${borderStyle} font-family: Arial, Helvetica, sans-serif; font-size: 13px; font-weight: bold; color: #475569;">
            ${escapeOutlookHtml(row.label)}
          </td>
          <td width="62%" valign="top" style="padding: 8px 10px; ${borderStyle} font-family: Arial, Helvetica, sans-serif; font-size: 13px; color: ${valColor}; word-break: break-word;">
            ${row.valueHtml}
          </td>
        </tr>
      `;
    })
    .join('');

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f8fafc" style="width: 100%; background-color: #f8fafc; border: 1px solid #cbd5e1; margin-bottom: 16px;">
      ${rowsHtml}
    </table>
  `;
}

export function renderOutlookStepRowHtml({
  stepNumber,
  title,
  bodyHtml,
  isLast = false,
}: {
  stepNumber: number;
  badgeBgHex?: string;
  title: string;
  bodyHtml: string;
  isLast?: boolean;
}): string {
  return `
    <tr>
      <td valign="top" style="padding: 0 0 ${isLast ? '0' : '10px'} 0; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 1.55; color: #1e293b;">
        <p style="margin: 0 0 2px 0; font-size: 13.5px; font-weight: bold; color: #0f172a;">${stepNumber}. ${escapeOutlookHtml(title)}</p>
        <p style="margin: 0; font-size: 13px; line-height: 1.55; color: #334155;">${bodyHtml}</p>
      </td>
    </tr>
  `;
}

export function renderOutlookCardShell({
  accentHex = '#0f766e',
  subtitle,
  greetingLine,
  introHtml,
  metadataStripHtml = '',
  bodySectionsHtml,
  ctaLabel,
  ctaUrl,
  ctaColorHex = '#0f766e',
  footerNoteHtml,
}: OutlookCardShellInput): string {
  const safeSubtitle = escapeOutlookHtml(subtitle);
  const safeGreeting = escapeOutlookHtml(greetingLine);

  const ctaHtml =
    ctaLabel && ctaUrl
      ? renderOutlookButtonHtml({ url: ctaUrl, label: ctaLabel, bgHex: ctaColorHex })
      : '';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeSubtitle}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: Arial, Helvetica, sans-serif; color: #1e293b;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#f8fafc" style="width: 100%; background-color: #f8fafc;">
      <tr>
        <td align="center" style="padding: 18px 12px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="#ffffff" style="width: 100%; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #cbd5e1; border-top: 3px solid ${accentHex};">
            <tr>
              <td style="background-color: #ffffff; padding: 18px 22px 12px 22px; border-bottom: 1px solid #e2e8f0; font-family: Arial, Helvetica, sans-serif;">
                <p style="margin: 0; font-size: 16px; font-weight: bold; color: #0f172a;">
                  India HIV/AIDS Alliance
                </p>
                <p style="margin: 3px 0 0 0; font-size: 12.5px; color: #475569;">
                  ${safeSubtitle}
                </p>
              </td>
            </tr>
            <tr>
              <td style="background-color: #ffffff; padding: 20px 22px; font-family: Arial, Helvetica, sans-serif; color: #1e293b;">
                <p style="margin: 0 0 10px 0; font-size: 14.5px; font-weight: bold; color: #0f172a;">
                  ${safeGreeting}
                </p>
                <p style="margin: 0 0 16px 0; font-size: 13.5px; line-height: 1.55; color: #334155;">
                  ${introHtml}
                </p>

                ${metadataStripHtml}
                ${bodySectionsHtml}
                ${ctaHtml}
              </td>
            </tr>
            <tr>
              <td style="background-color: #f8fafc; padding: 14px 22px; border-top: 1px solid #e2e8f0; font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.5; color: #475569;">
                <p style="margin: 0 0 6px 0;">${footerNoteHtml}</p>
                <p style="margin: 0 0 6px 0; color: #334155;">${escapeOutlookHtml(SPAM_FILTER_EMAIL_NOTE)}</p>
                <p style="margin: 0; font-size: 11px; color: #64748b;">
                  India HIV/AIDS Alliance - Childcare Support Portal
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
