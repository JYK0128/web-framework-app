import { type ValidationArguments, ValidatorConstraint, type ValidatorConstraintInterface } from 'class-validator';

import type { WebhookType } from '~/modules/system-config/webhook/webhook-config.dto';

const ALLOWED_WEBHOOK_HOSTS: Record<WebhookType, (hostname: string) => boolean> = {
  SLACK: (hostname) => hostname === 'hooks.slack.com',
  DISCORD: (hostname) => hostname === 'discord.com' || hostname === 'discordapp.com',
  CHANNEL_TALK: (hostname) => hostname === 'api.channel.io',
  TEAMS: (hostname) => hostname === 'outlook.office.com' || hostname.endsWith('.webhook.office.com'),
};

@ValidatorConstraint({ name: 'isWebhookUrlForProvider', async: false })
export class WebhookUrlValidator implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (typeof value !== 'string') return false;

    const { type } = args.object as { type?: WebhookType };
    const isAllowedHost = type && Object.hasOwn(ALLOWED_WEBHOOK_HOSTS, type)
      ? ALLOWED_WEBHOOK_HOSTS[type]
      : undefined;
    if (!isAllowedHost) return false;

    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
      return isAllowedHost(url.hostname.toLowerCase());
    }
    catch {
      return false;
    }
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid HTTPS webhook URL for the selected provider`;
  }
}
