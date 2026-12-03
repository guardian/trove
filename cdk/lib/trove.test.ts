import assert from 'node:assert/strict';
import { describe, it, snapshot } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { TroveOpenSearch } from './trove-open-search.ts';
import { Trove } from './trove.ts';

function singleResourceId(template: Template, type: string): string {
	const ids = Object.keys(template.findResources(type));
	assert.equal(ids.length, 1, `Expected exactly one ${type}`);
	return ids[0]!;
}

/** Normalise the 'gu:cdk:version' field if present, for consistent snapshots across version updates
 * @see https://github.com/guardian/cdk/blob/main/docs/best-practices.md#mocking-gucdkversion
 */
snapshot.setDefaultSnapshotSerializers([
	(value: unknown) =>
		JSON.stringify(
			value,
			(key, entry: unknown) => (key === 'gu:cdk:version' ? 'TEST' : entry),
			2,
		),
]);

void describe('The Trove stack', () => {
	void it('matches the snapshot', (context) => {
		const app = new App();
		const stack = new Trove(app, 'Trove', {
			stack: 'content-api-trove',
			stage: 'TEST',
			backfillImageDigest: 'sha256:test',
		});
		const template = Template.fromStack(stack);

		// Every method requires an API key, except GET /healthcheck.
		const healthcheckResourceIds = Object.entries(
			template.findResources('AWS::ApiGateway::Resource'),
		)
			.filter(
				([, resource]) =>
					(resource as { Properties: { PathPart: string } }).Properties
						.PathPart === 'healthcheck',
			)
			.map(([id]) => id);
		assert.equal(healthcheckResourceIds.length, 1);
		const methods = Object.entries(
			template.findResources('AWS::ApiGateway::Method'),
		).map(([id, method]) => {
			const { HttpMethod, ApiKeyRequired, ResourceId } = (
				method as {
					Properties: {
						HttpMethod: string;
						ApiKeyRequired?: boolean;
						ResourceId: unknown;
					};
				}
			).Properties;
			const isHealthcheck =
				HttpMethod === 'GET' &&
				JSON.stringify(ResourceId) ===
					JSON.stringify({ Ref: healthcheckResourceIds[0] });
			return { id, ApiKeyRequired, isHealthcheck };
		});
		assert.equal(methods.filter((m) => m.isHealthcheck).length, 1);
		for (const { id, ApiKeyRequired, isHealthcheck } of methods) {
			assert.equal(
				ApiKeyRequired === true,
				!isHealthcheck,
				`${id} should ${isHealthcheck ? 'not ' : ''}require an API key`,
			);
		}

		template.hasResourceProperties('AWS::SecretsManager::Secret', {
			Name: '/TEST/content-api-trove/trove/api-key',
			GenerateSecretString: {
				ExcludePunctuation: true,
				PasswordLength: 32,
			},
		});

		context.assert.snapshot(template.toJSON());
	});
});

void describe('The TroveOpenSearch stack', () => {
	void it('matches the snapshot', (context) => {
		const app = new App();
		const stack = new TroveOpenSearch(app, 'TroveOpenSearch', {
			stack: 'content-api-trove',
			stage: 'CODE',
		});
		const template = Template.fromStack(stack);

		context.assert.snapshot(template.toJSON());
	});
});
