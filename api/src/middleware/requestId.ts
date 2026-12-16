import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

const MAX_REQUEST_ID_LENGTH = 256;

export function requestId(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	const incoming = req.get(REQUEST_ID_HEADER);
	const id =
		incoming &&
		incoming.trim().length > 0 &&
		incoming.trim().length <= MAX_REQUEST_ID_LENGTH
			? incoming.trim()
			: randomUUID();
	res.locals.requestId = id;
	res.setHeader(REQUEST_ID_HEADER, id);
	next();
}

export function getRequestId(res: Response) {
	const maybeId = res.locals.requestId as unknown;
	if (typeof maybeId === 'string') {
		return maybeId;
	} else {
		throw new Error('Request id is not set.');
	}
}
