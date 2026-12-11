import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
	// eslint-disable-next-line @typescript-eslint/no-namespace -- augmenting Express's global types
	namespace Express {
		interface Locals {
			requestId?: string;
		}
	}
}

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

export function getRequestId(res: Response): string {
	const { requestId } = res.locals;
	if (requestId === undefined) {
		throw new Error('Request id is not set.');
	}
	return requestId;
}
