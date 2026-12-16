import type { GuStack } from '@guardian/cdk/lib/constructs/core/index.js';
import type { GuLambdaFunction } from '@guardian/cdk/lib/constructs/lambda/index.js';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { CfnAccessPolicy } from 'aws-cdk-lib/aws-opensearchserverless';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { parameterNames } from 'shared/parameters';
import { collectionName } from './trove-open-search.ts';

/** IAM access to the collection's data plane. What can be done in it is decided by its data access policies. */
function openSearchApiCallStatement(scope: GuStack): PolicyStatement {
	return new PolicyStatement({
		effect: Effect.ALLOW,
		actions: ['aoss:APIAccessAll'],
		resources: [
			StringParameter.valueForStringParameter(
				scope,
				parameterNames(scope.stage).openSearchCollectionArn,
			),
		],
	});
}

export type OpenSearchPermission = 'read' | 'write';

const kebabCaseToPascalCase = (value: string): string =>
	value
		.split('-')
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join('');

/** Grants a Lambda read or write access to the article indices, but not index administration: indices are created by apply-schema. */
export function grantOpenSearch(
	scope: GuStack,
	fn: GuLambdaFunction,
	permission: OpenSearchPermission,
): void {
	fn.addEnvironment(
		'OPENSEARCH_ENDPOINT',
		StringParameter.valueForStringParameter(
			scope,
			parameterNames(scope.stage).openSearchEndpoint,
		),
	);
	fn.addToRolePolicy(openSearchApiCallStatement(scope));

	const name = collectionName(scope.stage);
	const policyId = `${kebabCaseToPascalCase(fn.app)}DataAccessPolicy`;
	new CfnAccessPolicy(scope, policyId, {
		name: `${fn.app}-access-${scope.stage.toLowerCase()}`,
		type: 'data',
		policy: scope.toJsonString([
			{
				Rules: [
					{
						ResourceType: 'index',
						Resource: [`index/${name}/articles-*`],
						Permission: [
							permission === 'read'
								? 'aoss:ReadDocument'
								: 'aoss:WriteDocument',
						],
					},
				],
				Principal: [fn.role?.roleArn],
			},
		]),
	});
}
