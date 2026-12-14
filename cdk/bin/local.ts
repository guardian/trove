/**
 * Local only: synthesises the Trove stack for the LOCAL stage, to deploy into MiniStack (see scripts/local/deploy.sh).
 * A plain App rather than GuRoot, so it never appears in riff-raff.yaml.
 *
 *   node bin/local.ts <outdir>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { GuLambdaFunction } from '@guardian/cdk/lib/constructs/lambda/index.js';
import { App } from 'aws-cdk-lib';
import { Trove } from '../lib/trove.ts';

const outdir = process.argv[2];
if (!outdir) {
	throw new Error('Usage: node bin/local.ts <outdir>');
}

const app = new App({ outdir });
const trove = new Trove(app, 'Trove-LOCAL', {
	stack: 'content-api-trove',
	stage: 'LOCAL',
	env: { region: 'eu-west-1' },
	// The backfill is run directly with node locally, so its task definition is never started
	backfillImageDigest: 'sha256:local',
});

// Bedrock is the only service called on real AWS, with Janus credentials mounted into the Lambda container
const embedder = trove.node.findChild('TroveEmbedder') as GuLambdaFunction;
embedder.addEnvironment('BEDROCK_AWS_PROFILE', 'capi');
const api = trove.node.findChild('TroveAPILambda') as GuLambdaFunction;
api.addEnvironment('BEDROCK_AWS_PROFILE', 'capi');

const { templateFullPath } = app.synth().getStackByName(trove.stackName);

// MiniStack's CloudFormation can't create these, and nothing else references them.
// Locally, OpenSearch has no access policies, the backfill doesn't run on Fargate and the API has no DNS name.
const unsupportedTypes = new Set([
	'AWS::OpenSearchServerless::AccessPolicy',
	'AWS::ECS::ClusterCapacityProviderAssociations',
	// GuCname's Guardian DNS record, a CloudFormation extension only registered in Guardian accounts
	'Guardian::DNS::RecordSet',
]);
const template = JSON.parse(readFileSync(templateFullPath, 'utf8')) as {
	Resources: Record<string, { Type: string }>;
};
template.Resources = Object.fromEntries(
	Object.entries(template.Resources).filter(
		([, { Type }]) => !unsupportedTypes.has(Type),
	),
);
writeFileSync(templateFullPath, JSON.stringify(template, null, 1));
console.log(templateFullPath);
