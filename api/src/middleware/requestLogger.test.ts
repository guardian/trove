import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { APIGatewayProxyEvent, Context } from 'aws-lambda';
import type { Request } from 'express';
import { formatCombinedLog, resolveRequestId } from './requestLogger.ts';

void describe('resolveRequestId', () => {
	void it('uses the API Gateway request id when running in Lambda', () => {
		const req = {
			apiGateway: {
				event: {
					requestContext: { requestId: 'api-gateway-request-id' },
				} as APIGatewayProxyEvent,
				context: { awsRequestId: 'lambda-request-id' } as Context,
			},
		} as Request;

		assert.equal(resolveRequestId(req), 'api-gateway-request-id');
	});

	void it('generates a UUID outside Lambda', () => {
		assert.match(
			resolveRequestId({} as Request),
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);
	});
});

const fields = {
	ip: '203.0.113.1',
	date: new Date('2026-03-04T05:06:07Z'),
	method: 'GET',
	url: '/articles/a?b=c',
	httpVersion: '1.1',
	status: 200,
	contentLength: '1234',
	referer: 'https://example.com/',
	userAgent: 'curl/8.0',
};

void describe('formatCombinedLog', () => {
	void it('formats a request in the Combined Log Format', () => {
		assert.equal(
			formatCombinedLog(fields),
			'203.0.113.1 - - [04/Mar/2026:05:06:07 +0000] "GET /articles/a?b=c HTTP/1.1" 200 1234 "https://example.com/" "curl/8.0"',
		);
	});

	void it('uses - for missing values and escapes quoted values', () => {
		assert.equal(
			formatCombinedLog({
				...fields,
				ip: undefined,
				contentLength: undefined,
				referer: undefined,
				userAgent: 'evil" 500 "\\',
			}),
			'- - - [04/Mar/2026:05:06:07 +0000] "GET /articles/a?b=c HTTP/1.1" 200 - "-" "evil\\" 500 \\"\\\\"',
		);
	});
});
