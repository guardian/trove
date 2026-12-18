import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { createLogger } from './logger.ts';

function captureLog(fn: () => void): unknown {
	const log = mock.method(console, 'log', () => undefined);
	try {
		fn();
		return JSON.parse(log.mock.calls[0]?.arguments[0] as string);
	} finally {
		log.mock.restore();
	}
}

void describe('createLogger', () => {
	void it('includes the default fields, which the line can override', () => {
		const logger = createLogger({ requestId: 'abc', stage: 'CODE' });

		const logged = captureLog(() =>
			logger.log({ message: 'hello', stage: 'PROD' }),
		);

		assert.deepEqual(logged, {
			requestId: 'abc',
			stage: 'PROD',
			message: 'hello',
		});
	});

	void it('serialises errors', () => {
		const logger = createLogger();

		const logged = captureLog(() =>
			logger.log({ message: 'failed', error: new TypeError('boom') }),
		) as { error: { name: string; message: string; stack: string } };

		assert.equal(logged.error.name, 'TypeError');
		assert.equal(logged.error.message, 'boom');
		assert.match(logged.error.stack, /boom/);
	});

	void it('serialises BigInt values as strings', () => {
		const logger = createLogger({ requestId: 'abc' });

		const logged = captureLog(() =>
			logger.log({
				message: 'includes a field with a BigInt value',
				bigInt: 1n,
			}),
		) as Record<string, unknown>;

		assert.equal(logged.requestId, 'abc');
		assert.equal(logged.bigInt, '1');
	});

	void it('does not throw on values JSON cannot serialise', () => {
		const logger = createLogger({ requestId: 'abc' });
		const circular: Record<string, unknown> = {};
		circular.self = circular;

		const logged = captureLog(() =>
			logger.log({ message: 'circular', circular }),
		) as Record<string, unknown>;

		assert.equal(logged.requestId, 'abc');
		assert.equal(logged.message, 'circular');
		assert.equal(typeof logged.logSerialisationError, 'string');
	});
});
