import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import type { Client } from '@opensearch-project/opensearch';
import { createExpressApp } from './app.ts';

const openSearchClient = {
	get: () => Promise.reject(new Error('Unexpected OpenSearch call')),
} as unknown as Pick<Client, 'get'>;

async function startServer(
	t: TestContext,
	client: Pick<Client, 'get'> = openSearchClient,
): Promise<number> {
	// Port 0 lets the OS pick a free port
	const server = createExpressApp(client).listen(0);
	t.after(() => server.close());
	await new Promise((resolve) => server.once('listening', resolve));
	return (server.address() as AddressInfo).port;
}

void describe('createExpressApp', () => {
	void it('responds OK to /healthcheck', async (t) => {
		const port = await startServer(t);

		const response = await fetch(`http://localhost:${port}/healthcheck`);

		assert.equal(response.status, 200);
		assert.equal(await response.text(), 'OK');
	});
});
