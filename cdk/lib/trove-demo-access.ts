import type { GuStack } from '@guardian/cdk/lib/constructs/core/index.js';
import { GuDeveloperPolicy } from '@guardian/cdk/lib/constructs/iam/policies/developer-policy.js';
import { Duration } from 'aws-cdk-lib';
import { ArnPrincipal, PolicyStatement, Role } from 'aws-cdk-lib/aws-iam';
import { CfnAccessPolicy } from 'aws-cdk-lib/aws-opensearchserverless';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { parameterNames } from 'shared/parameters';
import { marengoResources } from './marengo.ts';

type DemoAccessProps = {
	collectionName: string;
	collectionArn: string;
	endpointParameter: StringParameter;
	janusRoleArn: string;
};

/**
 * Read-only access for running the Trove demo (demo/) against the collection. Only created in PROD.
 *
 * OpenSearch Serverless has no IAM actions finer than aoss:APIAccessAll; what a caller can do is decided by the data
 * access policies naming its role. Every Janus grant is a session of the same Janus role, which the engineer data
 * access policy lets write and delete. So the developer policy only allows assuming a dedicated role, and that role
 * is the one named in a read-only data access policy.
 */
export function addDemoAccess(
	scope: GuStack,
	{
		collectionName,
		collectionArn,
		endpointParameter,
		janusRoleArn,
	}: DemoAccessProps,
): void {
	const stage = scope.stage.toLowerCase();

	const role = new Role(scope, 'DemoReaderRole', {
		roleName: `trove-demo-reader-${stage}`,
		description: 'Read-only access to the Trove collection for the local demo',
		assumedBy: new ArnPrincipal(janusRoleArn),
		// Role chaining caps sessions at an hour anyway
		maxSessionDuration: Duration.hours(1),
	});
	role.addToPolicy(
		new PolicyStatement({
			actions: ['bedrock:InvokeModel'],
			resources: marengoResources,
		}),
	);
	role.addToPolicy(
		new PolicyStatement({
			actions: ['aoss:APIAccessAll'],
			resources: [collectionArn],
		}),
	);
	role.addToPolicy(
		new PolicyStatement({
			actions: ['ssm:GetParameter'],
			resources: [
				endpointParameter.parameterArn,
				// The shared CAPI key for running Trove locally, used for thumbnails
				StringParameter.fromStringParameterName(
					scope,
					'DemoCapiKey',
					parameterNames('LOCAL').capiKey,
				).parameterArn,
			],
		}),
	);

	new CfnAccessPolicy(scope, 'DemoReaderDataAccessPolicy', {
		name: `trove-demo-reader-${stage}`,
		type: 'data',
		policy: scope.toJsonString([
			{
				Rules: [
					{
						ResourceType: 'index',
						Resource: [`index/${collectionName}/articles-*`],
						// search, count and get; and the mapping
						Permission: ['aoss:ReadDocument', 'aoss:DescribeIndex'],
					},
				],
				Principal: [role.roleArn],
			},
		]),
	});

	new GuDeveloperPolicy(scope, 'DemoPolicy', {
		grantId: 'newsroom-ai-trove-demo',
		friendlyName: 'Run the Trove demo (read-only)',
		statements: [
			new PolicyStatement({
				actions: ['sts:AssumeRole'],
				resources: [role.roleArn],
			}),
		],
	});
}
