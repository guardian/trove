import type { NextFunction, Request, Response } from 'express';
import { createLogger, type Logger } from 'shared/logger';
import { getRequestId } from './requestId.ts';

/**
 * Must be registered after the requestId middleware.
 */
export function requestLogger(
	_req: Request,
	res: Response,
	next: NextFunction,
): void {
	res.locals.logger = createLogger({ requestId: getRequestId(res) });
	next();
}

export function getLogger(res: Response): Logger {
	const maybeLogger = res.locals.logger as Logger | undefined;
	if (maybeLogger) {
		return maybeLogger;
	} else {
		throw new Error('Logger is not set.');
	}
}
