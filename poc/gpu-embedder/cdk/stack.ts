import type { GuStackProps } from '@guardian/cdk/lib/constructs/core/index.js';
import { GuStack } from '@guardian/cdk/lib/constructs/core/index.js';
import {
	GuHttpsEgressSecurityGroup,
	GuVpc,
	SubnetType,
} from '@guardian/cdk/lib/constructs/ec2/index.js';
import type { App } from 'aws-cdk-lib';
import { CfnOutput, Duration, RemovalPolicy, Size } from 'aws-cdk-lib';
import { InstanceClass, InstanceSize, InstanceType } from 'aws-cdk-lib/aws-ec2';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import type { CfnFunction } from 'aws-cdk-lib/aws-lambda';
import {
	Architecture,
	CapacityProvider,
	DockerImageCode,
	DockerImageFunction,
	InstanceTypeFilter,
} from 'aws-cdk-lib/aws-lambda';
import { BlockPublicAccess, Bucket } from 'aws-cdk-lib/aws-s3';

export const MODEL_PREFIX = 'models/Qwen3-VL-Embedding-8B/';

const app = 'trove-gpu-embedder-poc';

// The bf16 weights are ~16.3 GB, so a 24 GB GPU leaves room for activations. In eu-west-1 that means an A10G (G5):
// G6 isn't offered there, and the vLLM base image needs CUDA compute capability 8.0+, which rules out T4s (G4dn).
const acceleratorMemoryGb = 24;
const allowedInstanceTypes = [
	InstanceType.of(InstanceClass.G5, InstanceSize.XLARGE2),
	InstanceType.of(InstanceClass.G5, InstanceSize.XLARGE4),
];
const largestInstanceVCpus = 16;

export interface GpuEmbedderPocProps extends GuStackProps {
	/**
	 * Digest (`sha256:…`) of the image to run. Until an image has been pushed, only the model bucket and
	 * the ECR repository are created.
	 */
	imageDigest?: string;
	/**
	 * Fixed number of execution environments, i.e. GPUs. 0 deactivates the function, so no instances run.
	 */
	executionEnvironments: number;
}

export class GpuEmbedderPoc extends GuStack {
	constructor(scope: App, id: string, props: GpuEmbedderPocProps) {
		super(scope, id, props);

		const modelBucket = new Bucket(this, 'ModelBucket', {
			blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
			enforceSSL: true,
			// Emptied by scripts/deploy.sh destroy, avoiding a custom resource (and its asset)
			removalPolicy: RemovalPolicy.DESTROY,
		});

		const repository = new Repository(this, 'Repository', {
			repositoryName: `${app}-${this.stage.toLowerCase()}`,
			removalPolicy: RemovalPolicy.DESTROY,
		});

		new CfnOutput(this, 'ModelBucketName', { value: modelBucket.bucketName });
		new CfnOutput(this, 'RepositoryUri', { value: repository.repositoryUri });

		if (!props.imageDigest) {
			return;
		}

		const vpc = GuVpc.fromIdParameter(this, 'Vpc');
		const capacityProvider = new CapacityProvider(this, 'CapacityProvider', {
			subnets: GuVpc.subnetsFromParameter(this, {
				type: SubnetType.PRIVATE,
				app,
			}),
			// Outbound HTTPS only: S3 for the model weights, plus image URLs in requests
			securityGroups: [
				new GuHttpsEgressSecurityGroup(this, 'SecurityGroup', { app, vpc }),
			],
			architectures: [Architecture.X86_64],
			instanceTypeFilter: InstanceTypeFilter.allow(allowedInstanceTypes),
			// A cost backstop: never more instances than the environments we ask for
			maxVCpuCount:
				Math.max(1, props.executionEnvironments) * largestInstanceVCpus,
		});

		const fn = new DockerImageFunction(this, 'Function', {
			functionName: `${app}-${this.stage}`,
			code: DockerImageCode.fromEcr(repository, {
				tagOrDigest: props.imageDigest,
			}),
			architecture: Architecture.X86_64,
			memorySize: 16384,
			// Also the init timeout, which covers streaming the weights and starting vLLM
			timeout: Duration.minutes(15),
			ephemeralStorageSize: Size.gibibytes(10),
			environment: {
				MODEL_ID: modelBucket.s3UrlForObject(MODEL_PREFIX),
				SERVED_MODEL_NAME: 'qwen3-vl-embedding-8b',
				// Streams the safetensors from S3 straight into GPU memory
				VLLM_LOAD_FORMAT: 'runai_streamer',
				VLLM_SERVER_ARGS: '--runner pooling',
				VLLM_GPU_MEM_UTIL: '0.9',
				VLLM_MAX_MODEL_LEN: '8192',
				VLLM_SERVER_TIMEOUT: '840',
			},
		});
		// An override rather than the typed property, which older aws-cdk-lib versions would silently drop
		(fn.node.defaultChild as CfnFunction).addPropertyOverride(
			'AcceleratorConfig.AcceleratorMemorySize',
			acceleratorMemoryGb,
		);
		modelBucket.grantRead(fn, `${MODEL_PREFIX}*`);

		capacityProvider.addFunction(fn, {
			// vLLM batches concurrent requests itself
			perExecutionEnvironmentMaxConcurrency: 16,
			// 16 GiB at 4 GiB per vCPU needs 4 vCPUs, which fits on a g5.2xlarge alongside Lambda's reservation
			executionEnvironmentMemoryGiBPerVCpu: 4,
			publishToLatestPublished: true,
			latestPublishedScalingConfig: {
				minExecutionEnvironments: props.executionEnvironments,
				maxExecutionEnvironments: props.executionEnvironments,
			},
		});

		new CfnOutput(this, 'FunctionName', { value: fn.functionName });
	}
}
