import { App } from 'aws-cdk-lib';
import { GpuEmbedderPoc } from './stack.ts';

// A plain App rather than GuRoot, so this PoC stays out of Trove's Riff-Raff manifest. Deploy it with scripts/deploy.sh.
const app = new App();

const imageDigest = app.node.tryGetContext('imageDigest') as string | undefined;
const executionEnvironments = Number(
	app.node.tryGetContext('environments') ?? 1,
);
if (!Number.isInteger(executionEnvironments) || executionEnvironments < 0) {
	throw new Error('environments must be a non-negative integer');
}

new GpuEmbedderPoc(app, 'TroveGpuEmbedderPoc-CODE', {
	stack: 'content-api-trove',
	stage: 'CODE',
	env: { region: 'eu-west-1' },
	imageDigest,
	executionEnvironments,
});
