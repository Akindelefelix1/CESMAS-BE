import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(private readonly config: ConfigService) {}

  async sendInstitutionVerificationCode(email: string, institutionName: string, code: string): Promise<void> {
    const host = this.config.get<string>('SMTP_HOST');
    const port = this.config.get<number>('SMTP_PORT');
    const user = this.config.get<string>('SMTP_USER');
    const password = this.config.get<string>('SMTP_PASSWORD');
    const from = this.config.get<string>('SMTP_FROM');
    if (!host || !port || !user || !password || !from) {
      throw new ServiceUnavailableException('Email delivery is not configured. Contact the system administrator.');
    }

    const transporter = nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: port !== 465, auth: { user, pass: password } });
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    const safeInstitutionName = institutionName.replace(/[&<>"']/g, (character) => entities[character] ?? character);
    try {
      await transporter.sendMail({
        from,
        to: email,
        subject: `Verify your email for ${institutionName.replace(/[\r\n]/g, ' ')}`,
        text: `Your CESMAS verification code is ${code}. It expires in 15 minutes.`,
        html: `<p>Your CESMAS verification code for <strong>${safeInstitutionName}</strong> is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:5px">${code}</p><p>This code expires in 15 minutes. If you did not request this, ignore this email.</p>`,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`Institution verification email delivery failed: ${detail}`);
      throw new ServiceUnavailableException('The verification email could not be sent. Check the SMTP settings and try again.');
    }
  }
}
