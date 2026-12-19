import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { PortfolioChangedEvent } from './portfolio-changed.event';

const logger = new Logger('PortfolioChangeAfterCommit');

/** Await invalidation, not background computation, after a committed write. */
export async function publishPortfolioChangeAfterCommit(
  emitter: EventEmitter2,
  userId: string
): Promise<void> {
  try {
    await emitter.emitAsync(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({ userId })
    );
  } catch (error) {
    // Never convert a committed write into a retryable failure.
    logger.error(
      'Committed portfolio change could not be notified',
      error instanceof Error ? error.stack : undefined
    );
  }
}
