import { AsyncLocalStorage } from 'node:async_hooks';
import { createLogger, type Logger } from 'shared/logger';

const loggerStorage = new AsyncLocalStorage<Logger>();

const defaultLogger = createLogger();

/**
 * Runs `fn` so that any code it calls, synchronously or asynchronously, gets `logger` from `getLogger()`.
 */
export function runWithLogger<T>(logger: Logger, fn: () => T): T {
	return loggerStorage.run(logger, fn);
}

/**
 * Returns the current request's logger, which includes its request id.
 * Outside a request, for example in unit tests, this returns a logger with no default fields.
 */
export function getLogger(): Logger {
	return loggerStorage.getStore() ?? defaultLogger;
}
