import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type ZohoTokenResponse = {
  access_token?: unknown;
  expires_in?: unknown;
};

export const institutionInvitationLifetimeDays = 7;
export const institutionInvitationLifetimeMs = institutionInvitationLifetimeDays * 24 * 60 * 60 * 1000;

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private cachedAccessToken?: string;
  private accessTokenExpiresAt = 0;
  private refreshInFlight: Promise<string> | undefined;

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    const hasSender = Boolean(this.config.get<string>('ZOHO_MAIL_API_URL')?.trim() && this.config.get<string>('ZOHO_MAIL_FROM')?.trim() && this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim());
    return hasSender && Boolean(this.config.get<string>('ZOHO_MAIL_API_TOKEN')?.trim() || this.hasRefreshConfig());
  }

  async sendAnnouncement(email: string, institutionName: string, subject: string, body: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) throw new ServiceUnavailableException('Institution email delivery is not configured. Choose in-app notification or contact the system administrator.');
    const safeSubject = subject.replace(/[\r\n]/g, ' ').trim();
    const content = this.escapeHtml(body).replace(/\n/g, '<br/>');
    const payload = { fromAddress: from, toAddress: email, subject: `${safeSubject} · ${institutionName.replace(/[\r\n]/g, ' ')}`, content: `<p>${content}</p><p><small>Sent by ${this.escapeHtml(institutionName)}</small></p>`, mailFormat: 'html', askReceipt: 'no' };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) {
      this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending an announcement`);
      throw new ServiceUnavailableException('The announcement email could not be sent. Check the institution email settings and retry failed deliveries.');
    }
  }

  async sendInstitutionVerificationCode(email: string, institutionName: string, code: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) {
      throw new ServiceUnavailableException('Zoho Mail API is not configured. Contact the system administrator.');
    }

    const payload = this.createEmailPayload(from, fromName, email, institutionName, code);
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) {
      response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    }

    if (!response.ok) {
      this.logger.error(`Zoho Mail API returned HTTP ${response.status}`);
      if (response.status === 401) {
        throw new ServiceUnavailableException('Zoho rejected the access token. Verify it is current or configure the OAuth refresh settings.');
      }
      if (response.status === 403) {
        throw new ServiceUnavailableException('Zoho denied email access. Ensure the token has the ZohoMail.messages.CREATE scope and the sender mailbox is authorized.');
      }
      if (response.status === 400) {
        throw new ServiceUnavailableException('Zoho rejected the email request. Verify the account ID in ZOHO_MAIL_API_URL and that ZOHO_MAIL_FROM matches the Zoho account.');
      }
      throw new ServiceUnavailableException('The verification email could not be sent. Check the Zoho Mail API settings and try again.');
    }
  }

  async sendPasswordResetCode(email: string, accountLabel: string, code: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) throw new ServiceUnavailableException('Password reset email is not configured. Contact the system administrator.');
    const safeLabel = this.escapeHtml(accountLabel);
    const safeFromName = this.escapeHtml(fromName);
    const payload = { fromAddress: from, toAddress: email, subject: 'Reset your CESMAS password', content: `<p>A password reset was requested for your ${safeLabel} account.</p><p>Enter this code in CESMAS to choose a new password:</p><p style="font-size:26px;font-weight:bold;letter-spacing:6px">${code}</p><p>This code expires in 15 minutes and can be used once. If you did not request this, ignore this email; your password will not change.</p><p>Regards,<br><strong>${safeFromName}</strong></p>`, mailFormat: 'html', askReceipt: 'no' };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) { this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending a password reset code`); throw new ServiceUnavailableException('The password reset email could not be sent. Check the Zoho Mail API settings.'); }
  }

  async sendStudentDeletionConfirmationCode(email: string, institutionName: string, requesterName: string, studentNumbers: string[], code: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName || !this.isConfigured()) throw new ServiceUnavailableException('Email delivery is not configured; student deletion cannot be confirmed.');
    const safe = (value: string) => this.escapeHtml(value);
    const payload = { fromAddress: from, toAddress: email, subject: `Student deletion confirmation · ${institutionName.replace(/[\r\n]/g, ' ')}`, content: `<p>A student record deletion was requested for <strong>${safe(institutionName)}</strong>.</p><p><strong>Requested by:</strong> ${safe(requesterName)}</p><p><strong>Student record${studentNumbers.length === 1 ? '' : 's'}:</strong> ${studentNumbers.map(safe).join(', ')}</p><p>Enter this confirmation code in CESMAS to authorize the deletion:</p><p style="font-size:26px;font-weight:bold;letter-spacing:6px">${code}</p><p>This code expires in 10 minutes and can be used once. If you did not expect this request, do not share the code.</p><p>Regards,<br><strong>${safe(fromName)}</strong></p>`, mailFormat: 'html', askReceipt: 'no' };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) { this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending a student deletion confirmation`); throw new ServiceUnavailableException('The student deletion code could not be emailed to the super administrator.'); }
  }

  async sendInstitutionInvitation(email: string, institutionName: string, inviterName: string, role: string, token: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) throw new ServiceUnavailableException('Zoho Mail API is not configured. Contact the system administrator.');
    const origins = this.config.get<string[]>('frontendOrigins') ?? ['https://cesmas.onrender.com'];
    const inviteUrl = new URL('/institution/invitation/accept', origins[0] ?? 'https://cesmas.onrender.com');
    inviteUrl.searchParams.set('token', token);
    const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
    const payload = { fromAddress: from, toAddress: email, subject: `Invitation to join ${institutionName.replace(/[\r\n]/g, ' ')}`,
      content: `<p>Hello,</p><p>${escape(inviterName)} invited you to join <strong>${escape(institutionName)}</strong> on CESMAS as <strong>${escape(role)}</strong>.</p><p><a href="${inviteUrl.toString()}">Accept your invitation</a> and set up your account. This secure link expires in ${institutionInvitationLifetimeDays} days.</p><p>If you were not expecting this invitation, you can ignore this email.</p><p>Regards,<br><strong>${escape(fromName)}</strong></p>`, mailFormat: 'html', askReceipt: 'no' };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) { this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending an institution invitation`); throw new ServiceUnavailableException('The invitation email could not be sent. Check the Zoho Mail API settings.'); }
  }

  async sendStudentWelcome(email: string, institutionName: string, studentName: string, studentNumber: string, programme: string, token: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) throw new ServiceUnavailableException('Student account email is not configured. Contact the system administrator.');
    const origins = this.config.get<string[]>('frontendOrigins') ?? ['https://cesmas.onrender.com'];
    const setupUrl = new URL('/student/activate', origins[0] ?? 'https://cesmas.onrender.com');
    setupUrl.searchParams.set('token', token);
    const safe = (value: string) => this.escapeHtml(value);
    const payload = { fromAddress: from, toAddress: email, subject: `Set up your CESMAS student portal · ${institutionName.replace(/[\r\n]/g, ' ')}`,
      content: `<p>Hello ${safe(studentName)},</p><p>Your student record at <strong>${safe(institutionName)}</strong> is ready.</p><p><strong>Student ID:</strong> ${safe(studentNumber)}<br/><strong>Programme:</strong> ${safe(programme)}</p><p><a href="${setupUrl.toString()}">Set your password and activate your student portal access</a>. This secure setup link expires in ${institutionInvitationLifetimeDays} days.</p><p>After setup, sign in at <a href="${new URL('/student/login', origins[0] ?? 'https://cesmas.onrender.com').toString()}">the CESMAS student login</a>. To change your password later, choose "Forgot password" on the sign-in page.</p><p>If you were not expecting this student record, contact your institution.</p><p>Regards,<br/><strong>${safe(fromName)}</strong></p>`, mailFormat: 'html', askReceipt: 'no' };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) { this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending a student account email`); throw new ServiceUnavailableException('The student account email could not be sent. Check the Zoho Mail API settings.'); }
  }

  async sendLoginAlert(email: string, administratorName: string, institutionName: string, unsubscribeToken: string): Promise<void> {
    const apiUrl = this.config.get<string>('ZOHO_MAIL_API_URL')?.trim();
    const from = this.config.get<string>('ZOHO_MAIL_FROM')?.trim();
    const fromName = this.config.get<string>('ZOHO_MAIL_FROM_NAME')?.trim();
    if (!apiUrl || !from || !fromName) throw new ServiceUnavailableException('Login alert email is not configured.');

    const origins = this.config.get<string[]>('frontendOrigins') ?? ['https://cesmas.onrender.com'];
    const unsubscribeUrl = new URL('/institution/login-alerts/unsubscribe', origins[0] ?? 'https://cesmas.onrender.com');
    unsubscribeUrl.searchParams.set('token', unsubscribeToken);
    const safeName = this.escapeHtml(administratorName);
    const safeInstitution = this.escapeHtml(institutionName);
    const loginTime = new Intl.DateTimeFormat('en-NG', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date());
    const payload = {
      fromAddress: from,
      toAddress: email,
      subject: `New CESMAS sign-in · ${institutionName.replace(/[\r\n]/g, ' ')}`,
      content: `<p>Hello ${safeName},</p><p>Your CESMAS administrator account for <strong>${safeInstitution}</strong> was just used to sign in.</p><p><strong>Time:</strong> ${loginTime} (Africa/Lagos)</p><p>If this was you, no action is needed. If you do not recognize this sign-in, change your password and contact your institution support.</p><p>To stop receiving an email after each sign-in, <a href="${unsubscribeUrl.toString()}">open this secure notification settings link</a> and confirm that you want to turn login alerts off. You can turn them back on any time in CESMAS Profile settings.</p><p>Regards,<br><strong>${this.escapeHtml(fromName)}</strong></p>`,
      mailFormat: 'html',
      askReceipt: 'no',
    };
    let response = await this.send(apiUrl, await this.getAccessToken(), payload);
    if (response.status === 401 && this.hasRefreshConfig()) response = await this.send(apiUrl, await this.refreshAccessToken(), payload);
    if (!response.ok) {
      this.logger.error(`Zoho Mail API returned HTTP ${response.status} while sending a login alert`);
      throw new ServiceUnavailableException('The login alert email could not be sent. Check the Zoho Mail API settings.');
    }
  }

  private createEmailPayload(from: string, fromName: string, email: string, institutionName: string, code: string) {
    const safeInstitutionName = this.escapeHtml(institutionName);
    const safeFromName = this.escapeHtml(fromName);

    return {
      fromAddress: from,
      toAddress: email,
      subject: `Verify your email for ${institutionName.replace(/[\r\n]/g, ' ')}`,
      content: `<p>Your CESMAS verification code for <strong>${safeInstitutionName}</strong> is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:5px">${code}</p><p>This code expires in 15 minutes. If you did not request this, ignore this email.</p><p>Regards,<br><strong>${safeFromName}</strong></p>`,
      mailFormat: 'html',
      askReceipt: 'no',
    };
  }

  private escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[character] ?? character);
  }

  private async send(apiUrl: string, token: string, payload: ReturnType<EmailService['createEmailPayload']>): Promise<Response> {
    try {
      return await fetch(apiUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Zoho-oauthtoken ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`Zoho Mail API request failed: ${detail}`);
      throw new ServiceUnavailableException('The verification email could not be sent. Check the Zoho Mail API settings and try again.');
    }
  }

  private async getAccessToken(): Promise<string> {
    if (!this.cachedAccessToken) {
      const configuredToken = this.config.get<string>('ZOHO_MAIL_API_TOKEN')?.trim();
      if (configuredToken) {
        this.cachedAccessToken = configuredToken.replace(/^Zoho-oauthtoken\s+/i, '');
        this.accessTokenExpiresAt = Number.POSITIVE_INFINITY;
      }
    }
    if (this.cachedAccessToken && Date.now() < this.accessTokenExpiresAt) return this.cachedAccessToken;
    if (this.hasRefreshConfig()) return this.refreshAccessToken();
    throw new ServiceUnavailableException('Zoho Mail API access token is missing or expired. Configure OAuth refresh settings.');
  }

  private hasRefreshConfig(): boolean {
    return Boolean(
      this.config.get<string>('ZOHO_MAIL_CLIENT_ID')?.trim()
      && this.config.get<string>('ZOHO_MAIL_CLIENT_SECRET')?.trim()
      && this.config.get<string>('ZOHO_MAIL_REFRESH_TOKEN')?.trim()
      && this.config.get<string>('ZOHO_MAIL_TOKEN_URL')?.trim(),
    );
  }

  private async refreshAccessToken(): Promise<string> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const request = this.requestNewAccessToken();
    this.refreshInFlight = request;
    try {
      return await request;
    } finally {
      if (this.refreshInFlight === request) this.refreshInFlight = undefined;
    }
  }

  private async requestNewAccessToken(): Promise<string> {
    const tokenUrl = this.config.getOrThrow<string>('ZOHO_MAIL_TOKEN_URL').trim();
    const url = new URL(tokenUrl);
    url.searchParams.set('refresh_token', this.config.getOrThrow<string>('ZOHO_MAIL_REFRESH_TOKEN').trim());
    url.searchParams.set('grant_type', 'refresh_token');
    url.searchParams.set('client_id', this.config.getOrThrow<string>('ZOHO_MAIL_CLIENT_ID').trim());
    url.searchParams.set('client_secret', this.config.getOrThrow<string>('ZOHO_MAIL_CLIENT_SECRET').trim());

    let response: Response;
    try {
      response = await fetch(url, { method: 'POST' });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`Zoho OAuth token refresh failed: ${detail}`);
      throw new ServiceUnavailableException('Zoho Mail OAuth token refresh failed. Check the OAuth settings and try again.');
    }
    if (!response.ok) {
      this.logger.error(`Zoho OAuth token endpoint returned HTTP ${response.status}`);
      throw new ServiceUnavailableException('Zoho Mail OAuth token refresh failed. Check the OAuth settings and try again.');
    }

    const result = await response.json() as ZohoTokenResponse;
    if (typeof result.access_token !== 'string' || result.access_token.length === 0) {
      this.logger.error('Zoho OAuth token endpoint returned no access token');
      throw new ServiceUnavailableException('Zoho Mail OAuth token refresh failed. Check the OAuth settings and try again.');
    }

    const expiresIn = typeof result.expires_in === 'number' ? result.expires_in : 3600;
    this.cachedAccessToken = result.access_token;
    this.accessTokenExpiresAt = Date.now() + Math.max(0, expiresIn - 60) * 1000;
    return this.cachedAccessToken;
  }
}
