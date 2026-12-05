import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { createTransport } from 'nodemailer';

import { isConfiguredEmailProviderConfig } from '#notification/email-config';
import { type EmailAdapter, type EmailMessage, NOTIFICATION_MODULE_OPTIONS, type NotificationModuleOptions } from '#notification/notification.interface';

@Injectable()
export class SmtpAdapter implements EmailAdapter {
  constructor(@Inject(NOTIFICATION_MODULE_OPTIONS) private readonly options: NotificationModuleOptions) {}

  async send(message: EmailMessage, rawProviderConfig: unknown): Promise<string | undefined> {
    if (!isConfiguredEmailProviderConfig(rawProviderConfig)) {
      throw new ApplicationError({ code: 'NOTIFICATION_SEND_FAILED', message: `이메일: SMTP 발송 설정이 완전하지 않습니다.`, status: HttpStatus.BAD_GATEWAY });
    }
    const { from, smtp } = rawProviderConfig;

    let transporter: ReturnType<typeof createTransport> | undefined;
    try {
      transporter = createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        auth: { user: smtp.user, pass: smtp.pass },
        connectionTimeout: TimeUtil.ms.second(this.options.smtpConnectionTimeoutSeconds),
        greetingTimeout: TimeUtil.ms.second(this.options.smtpGreetingTimeoutSeconds),
        socketTimeout: TimeUtil.ms.second(this.options.smtpSocketTimeoutSeconds),
      });
      const info: unknown = await transporter.sendMail({ ...message, from });
      if (typeof info === 'object' && info !== null && 'messageId' in info && typeof info.messageId === 'string') return info.messageId;
      return undefined;
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'NOTIFICATION_SEND_FAILED', status: HttpStatus.BAD_GATEWAY });
    }
    finally {
      transporter?.close();
    }
  }
}
