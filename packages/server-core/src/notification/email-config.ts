import type { EmailConfigDto } from '#notification/dto/email-config.dto';
import type { SmtpEmailDetailsDto } from '#notification/dto/smtp-config.dto';

type ConfiguredSmtpEmailDetails = SmtpEmailDetailsDto & {
  host: string
  port: number
  user: string
  pass: string
};

export function isConfiguredEmailProviderConfig(value: unknown): value is EmailConfigDto & { from: string, smtp: ConfiguredSmtpEmailDetails } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const email = value as Record<string, unknown>;
  if (typeof email.from !== 'string' || !email.from.trim()) return false;
  if (typeof email.smtp !== 'object' || email.smtp === null || Array.isArray(email.smtp)) return false;

  const smtp = email.smtp as Record<string, unknown>;
  return typeof smtp.host === 'string'
    && smtp.host.trim().length > 0
    && typeof smtp.port === 'number'
    && Number.isInteger(smtp.port)
    && smtp.port >= 1
    && smtp.port <= 65_535
    && (smtp.secure === undefined || typeof smtp.secure === 'boolean')
    && typeof smtp.user === 'string'
    && smtp.user.trim().length > 0
    && typeof smtp.pass === 'string'
    && smtp.pass.length > 0;
}
