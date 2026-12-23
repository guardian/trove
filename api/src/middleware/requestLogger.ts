import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEvent, Context } from 'aws-lambda';
import type { NextFunction, Request, Response } from 'express';
import { createLogger } from 'shared/logger';
import { runWithLogger } from '../logger.ts';

declare global {
	// eslint-disable-next-line @typescript-eslint/no-namespace -- augmenting Express's global types
	namespace Express {
		interface Request {
			/** Set by the requestLogger middleware, which is registered before all other handlers. */
			id: string;
			/** Set by serverless-http when running in Lambda; absent when running locally. */
			apiGateway?: { event: APIGatewayProxyEvent; context: Context };
		}
	}
}

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Uses API Gateway's request id, so logs and error responses can be matched
 * to its access logs, or generates one when running outside Lambda.
 * Client-supplied `x-request-id` headers are ignored, so they can't be spoofed.
 */
export function resolveRequestId(req: Request): string {
	return req.apiGateway?.event.requestContext.requestId ?? randomUUID();
}

const MONTHS = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec',
];

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Formats a date as `10/Oct/2000:13:55:36 +0000`, in UTC.
 */
function formatClfDate(date: Date): string {
	return `${pad(date.getUTCDate())}/${MONTHS[date.getUTCMonth()]}/${date.getUTCFullYear()}:${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

// Escapes values that appear inside double quotes, so they can't break the line's structure
const quoted = (value: string | undefined) =>
	value ? `"${value.replace(/["\\]/g, '\\$&')}"` : '"-"';

interface AccessLogFields {
	ip: string | undefined;
	date: Date;
	method: string;
	url: string;
	httpVersion: string;
	status: number;
	contentLength: string | undefined;
	referer: string | undefined;
	userAgent: string | undefined;
}

/**
 * e.g.
 * `127.0.0.1 - - [10/Oct/2000:13:55:36 +0000] "GET /path HTTP/1.1" 200 2326 "-" "curl/8.0"`
 *
 * @see https://httpd.apache.org/docs/current/logs.html#combined
 */
export function formatCombinedLog(fields: AccessLogFields): string {
	const requestLine = quoted(
		`${fields.method} ${fields.url} HTTP/${fields.httpVersion}`,
	);
	return [
		fields.ip ?? '-',
		'-',
		'-',
		`[${formatClfDate(fields.date)}]`,
		requestLine,
		fields.status,
		fields.contentLength ?? '-',
		quoted(fields.referer),
		quoted(fields.userAgent),
	].join(' ');
}

/**
 * Sets the request's id (on `req.id` and the `x-request-id` response header) and creates
 * a logger with its id, method and path as default fields, which `getLogger()` returns
 * for the rest of the request, including in the error handler.
 * Logs a line once the response has been sent.
 * Must be registered before all other handlers.
 *
 * `req.ip` is the client's IP: behind API Gateway, serverless-http sets the socket's
 * remote address from `requestContext.identity.sourceIp`. Express's `trust proxy`
 * setting should stay off, otherwise clients could spoof it with `X-Forwarded-For`.
 */
export function requestLogger(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	const requestId = resolveRequestId(req);
	req.id = requestId;
	res.setHeader(REQUEST_ID_HEADER, requestId);

	// Read before routing, as sub-routers rewrite req.path and req.url
	const { method, path, originalUrl: url, httpVersion, ip } = req;
	const awsRequestId = req.apiGateway?.context.awsRequestId;
	const logger = createLogger({
		requestId,
		...(awsRequestId && { awsRequestId }),
		method,
		path,
	});

	const date = new Date();
	const start = performance.now();
	const referer = req.get('referer');
	const userAgent = req.get('user-agent');
	res.once('finish', () => {
		const status = res.statusCode;
		const contentLengthHeader = res.getHeader('content-length');
		const contentLength =
			contentLengthHeader === undefined
				? undefined
				: String(contentLengthHeader);
		logger.log({
			message: formatCombinedLog({
				ip,
				date,
				method,
				url,
				httpVersion,
				status,
				contentLength,
				referer,
				userAgent,
			}),
			ip,
			status,
			contentLength,
			referer,
			userAgent,
			durationMs: Math.round(performance.now() - start),
		});
	});

	runWithLogger(logger, next);
}
