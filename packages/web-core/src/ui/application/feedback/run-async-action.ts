import { ApplicationError, createLogger } from '@pkg/shared/common';

const logger = createLogger('ui-action');

export function runAsyncAction(action: () => void | Promise<unknown>): void {
  try {
    void Promise.resolve(action()).catch(logActionError);
  }
  catch (error) {
    logActionError(error);
  }
}

function logActionError(error: unknown): void {
  if (error instanceof ApplicationError) return;
  logger.error('UI action failed', {
    event: 'ui.action.failure',
    reason: error instanceof Error ? error.name : 'UnknownError',
  });
}
