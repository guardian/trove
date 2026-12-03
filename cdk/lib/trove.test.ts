import { describe, it, snapshot } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { TroveOpenSearch } from './trove-open-search.ts';
import { Trove } from './trove.ts';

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

		template.resourcePropertiesCountIs(
			'AWS::ApiGateway::Method',
			{
				ApiKeyRequired: true,
				HttpMethod: 'ANY',
			},
			2,
		);
		template.resourcePropertiesCountIs(
			'AWS::ApiGateway::Method',
			{
				ApiKeyRequired: false,
				HttpMethod: 'GET',
			},
			1,
		);
		template.hasResourceProperties('AWS::SecretsManager::Secret', {
			Name: '/TEST/content-api-trove/trove/api-key',
			GenerateSecretString: {
				ExcludePunctuation: true,
				PasswordLength: 32,
			},
		});
		template.hasResourceProperties('AWS::ApiGateway::UsagePlan', {
			Quota: {
				Limit: 100,
				Period: 'DAY',
			},
			Throttle: {
				BurstLimit: 5,
				RateLimit: 1,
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
