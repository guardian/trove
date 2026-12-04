import { describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { GpuEmbedderPoc } from './stack.ts';

const synth = (props: {
	imageDigest?: string;
	executionEnvironments: number;
}) =>
	Template.fromStack(
		new GpuEmbedderPoc(new App(), 'GpuEmbedderPoc', {
			stack: 'content-api-trove',
			stage: 'CODE',
			...props,
		}),
	);

void describe('The GpuEmbedderPoc stack', () => {
	void it('only creates the bucket and repository until an image is pushed', () => {
		const template = synth({ executionEnvironments: 1 });

		template.resourceCountIs('AWS::S3::Bucket', 1);
		template.resourceCountIs('AWS::ECR::Repository', 1);
		template.resourceCountIs('AWS::Lambda::CapacityProvider', 0);
		template.resourcePropertiesCountIs(
			'AWS::Lambda::Function',
			{ PackageType: 'Image' },
			0,
		);
	});

	void it('runs the pushed image on a GPU, with a fixed number of execution environments', () => {
		const template = synth({
			imageDigest: 'sha256:test',
			executionEnvironments: 0,
		});

		template.hasResourceProperties('AWS::Lambda::Function', {
			PackageType: 'Image',
			Code: {
				ImageUri: Match.objectLike({
					'Fn::Join': ['', Match.arrayWith(['@sha256:test'])],
				}),
			},
			AcceleratorConfig: { AcceleratorMemorySize: 24 },
			FunctionScalingConfig: {
				MinExecutionEnvironments: 0,
				MaxExecutionEnvironments: 0,
			},
		});
	});
});
