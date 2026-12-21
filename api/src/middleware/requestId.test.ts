import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { APIGatewayProxyEvent, Context } from 'aws-lambda';
import type { Request, Response } from 'express';
import { getRequestId, requestId } from './requestId.ts';

function runMiddleware(req: Partial<Request>): Response {
	const res = {
		locals: {},
		setHeader: () => res,
	} as unknown as Response;
	requestId(req as Request, res, () => undefined);
	return res;
}

void describe('requestId', () => {
	void it('uses the API Gateway request id when running in Lambda', () => {
		const res = runMiddleware({
			apiGateway: {
				event: {
					requestContext: { requestId: 'api-gateway-request-id' },
				} as APIGatewayProxyEvent,
				context: { awsRequestId: 'lambda-request-id' } as Context,
			},
		});

		assert.equal(getRequestId(res), 'api-gateway-request-id');
	});

	void it('generates a UUID outside Lambda', () => {
		const res = runMiddleware({});

		assert.match(
			getRequestId(res),
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);
	});
});
