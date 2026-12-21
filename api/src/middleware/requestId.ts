import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEvent, Context } from 'aws-lambda';
import type { NextFunction, Request, Response } from 'express';

declare global {
	// eslint-disable-next-line @typescript-eslint/no-namespace -- augmenting Express's global types
	namespace Express {
		interface Locals {
			requestId?: string;
		}
		interface Request {
			/** Set by serverless-http when running in Lambda; absent when running locally. */
			apiGateway?: { event: APIGatewayProxyEvent; context: Context };
		}
	}
}

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Uses API Gateway's request id, so logs and error responses can be matched
 * to its access logs, or generates one when running outside Lambda.
 */
export function requestId(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	const id = req.apiGateway?.event.requestContext.requestId ?? randomUUID();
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
