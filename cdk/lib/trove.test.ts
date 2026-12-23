import assert from 'node:assert/strict';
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

		// Every method requires an API key, except GET on /healthcheck and the temporary /demo UI.
		// In the template, each route only records its last path segment and its parent, so /demo/{proxy+} can't be told
		// apart from the root {proxy+} without following parents. CDK names each method after its full path instead
		// (e.g. TroveAPILambdatroveapiTESTdemoproxyGET068B7594), so we match on that.
		const publicMethodIds = Object.entries(
			template.findResources('AWS::ApiGateway::Method'),
		)
			.filter(
				([, method]) =>
					(method as { Properties: { ApiKeyRequired?: boolean } }).Properties
						.ApiKeyRequired !== true,
			)
			.map(([id]) => id.match(/troveapiTEST(\w+)[0-9A-F]{8}$/)?.[1]);
		assert.deepEqual(publicMethodIds.sort(), [
			'demoGET',
			'demoproxyGET',
			'healthcheckGET',
		]);

		context.assert.snapshot(template.toJSON());
	});

	for (const stage of ['CODE', 'LOCAL'] as const) {
		void it(`does not create alarms in ${stage}`, () => {
			const app = new App();
			const stack = new Trove(app, 'Trove', {
				stack: 'content-api-trove',
				stage,
				backfillImageDigest: 'sha256:test',
			});
			const template = Template.fromStack(stack);

			assert.equal(
				Object.keys(template.findResources('AWS::CloudWatch::Alarm')).length,
				0,
			);
		});
	}
});

void describe('The TroveOpenSearch stack', () => {
	for (const stage of ['CODE', 'PROD'] as const) {
		void it(`matches the ${stage} snapshot`, (context) => {
			const app = new App();
			const stack = new TroveOpenSearch(app, 'TroveOpenSearch', {
				stack: 'content-api-trove',
				stage,
			});
			const template = Template.fromStack(stack);

			context.assert.snapshot(template.toJSON());
		});
	}
});
