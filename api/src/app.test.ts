import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import type { Client } from '@opensearch-project/opensearch';
import { createExpressApp } from './app.ts';

const openSearchClient = {
	get: () => Promise.reject(new Error('Unexpected OpenSearch call')),
} as unknown as Pick<Client, 'get'>;

void describe('createExpressApp', () => {
	void it('responds OK to /healthcheck', async (t) => {
		// Port 0 lets the OS pick a free port
		const server = createExpressApp(openSearchClient).listen(0);
		t.after(() => server.close());
		await new Promise((resolve) => server.once('listening', resolve));
		const { port } = server.address() as AddressInfo;

		const response = await fetch(`http://localhost:${port}/healthcheck`);

		assert.equal(response.status, 200);
		assert.equal(await response.text(), 'OK');
	});
});
