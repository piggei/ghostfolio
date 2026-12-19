import { Logger } from '@nestjs/common';

/**
 * Start optional work immediately, without delaying its caller or converting
 * a successful primary operation into a failure. Handle both synchronous
 * throws and rejected promises. Never use for required transaction work.
 */
export async function runBestEffortInBackground(
  operation: () => Promise<unknown>,
  message: string,
  context: string
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    Logger.warn(
      message,
      error instanceof Error
        ? (error.stack ?? error.message)
        : 'Non-Error rejection',
      context
    );
  }
}
