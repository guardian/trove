import { GuCertificate } from '@guardian/cdk/lib/constructs/acm/index.js';
import type { GuStackProps } from '@guardian/cdk/lib/constructs/core/index.js';
import { GuStack } from '@guardian/cdk/lib/constructs/core/index.js';
import { GuCname } from '@guardian/cdk/lib/constructs/dns/index.js';
import {
	GuHttpsEgressSecurityGroup,
	GuVpc,
	SubnetType,
} from '@guardian/cdk/lib/constructs/ec2/index.js';
import { GuRepository } from '@guardian/cdk/lib/constructs/ecr/repository.js';
import { GuEcsTask } from '@guardian/cdk/lib/constructs/ecs/index.js';
import { GuDeveloperPolicy } from '@guardian/cdk/lib/constructs/iam/policies/developer-policy.js';
import { GuLambdaFunction } from '@guardian/cdk/lib/constructs/lambda/index.js';
import { GuKinesisLambdaExperimental } from '@guardian/cdk/lib/experimental/patterns/kinesis-lambda.js';
import { GuApiLambda } from '@guardian/cdk/lib/patterns/api-lambda.js';
import { StreamRetry } from '@guardian/cdk/lib/utils/lambda/event-source.js';
import type { App } from 'aws-cdk-lib';
import { ArnFormat, Duration } from 'aws-cdk-lib';
import {
	AccessLogField,
	AccessLogFormat,
	ApiKey,
	LogGroupLogDestination,
	Period,
	UsagePlan,
} from 'aws-cdk-lib/aws-apigateway';
import {
	Alarm,
	ComparisonOperator,
	TreatMissingData,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { ContainerInsights } from 'aws-cdk-lib/aws-ecs';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LoggingFormat, Runtime } from 'aws-cdk-lib/aws-lambda';
import { StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { JsonPath } from 'aws-cdk-lib/aws-stepfunctions';
import { parameterNames } from 'shared/parameters';
import type { Stage } from 'shared/stage';
import { marengoResources } from './marengo.ts';
import { grantOpenSearch } from './trove-open-search-access.ts';

function sharedLambdaProps(appName: string, stage: Stage | 'TEST') {
	return {
		app: appName,
		fileName: `${appName}.zip`,
		functionName: `${appName}-${stage}`,
		runtime: Runtime.NODEJS_24_X,
		handler: 'index.handler',
		loggingFormat: LoggingFormat.TEXT,
	};
}

export interface TroveProps extends GuStackProps {
	// LOCAL is deployed to MiniStack by scripts/local/deploy.sh
	stage: Stage | 'TEST';
	/**
	 * Digest (e.g. `sha256:abc…`) of the trove-backfill image in the central ECR repository.
	 * Baked into the template, so a Riff-Raff CloudFormation deploy is all that's needed to roll out a new image.
	 */
	backfillImageDigest: string;
}

const marengoInvokeStatement = new PolicyStatement({
	effect: Effect.ALLOW,
	actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
	resources: marengoResources,
});

// Lambda's recommendation: at least 6x the function timeout, so retries don't overlap
const embedderTimeout = Duration.seconds(60);
const embedderQueueVisibilityTimeout = Duration.seconds(
	embedderTimeout.toSeconds() * 6,
);

const CONCURRENCY: Record<
	TroveProps['stage'],
	{ listener: number; backfill: number; total: number }
> = {
	PROD: { listener: 2, backfill: 3, total: 5 },
	CODE: { listener: 2, backfill: 2, total: 4 },
	TEST: { listener: 2, backfill: 2, total: 2 },
	LOCAL: { listener: 2, backfill: 2, total: 4 },
};

export class Trove extends GuStack {
	constructor(scope: App, id: string, props: TroveProps) {
		super(scope, id, props);

		const alarmTopic = createAlarmTopic(this);

		const capiKey = StringParameter.fromStringParameterName(
			this,
			'TroveCapiKey',
			parameterNames(this.stage).capiKey,
		);

		const listener = new GuKinesisLambdaExperimental(this, 'TroveListener', {
			...sharedLambdaProps('trove-listener', props.stage),
			monitoringConfiguration: alarmTopic
				? { snsTopicName: alarmTopic.topicName, toleratedErrorPercentage: 0 }
				: { noMonitoring: true },
			errorHandlingConfiguration: {
				retryBehaviour: StreamRetry.maxAttempts(3),
				bisectBatchOnError: true,
			},
			existingKinesisStream: {
				externalKinesisStreamName: `content-api-firehose-v2-${this.stage}`,
			},
			processingProps: {
				startingPosition: StartingPosition.LATEST,
				// Matches the SQS SendMessageBatch limit, so each Kinesis batch is a single SQS request
				batchSize: 10,
				maxBatchingWindow: Duration.seconds(10),
			},
		});

		if (alarmTopic) {
			const iteratorAgeThreshold = Duration.minutes(5);
			const iteratorAgeAlarm = new Alarm(
				this,
				'TroveListenerIteratorAgeAlarm',
				{
					alarmName: `trove-listener Kinesis iterator age in ${props.stage}`,
					alarmDescription: `trove-listener Kinesis iterator age exceeded ${iteratorAgeThreshold.toMinutes()} minutes in ${props.stage}`,
					metric:
						listener.kinesisStream.metricGetRecordsIteratorAgeMilliseconds({
							period: Duration.minutes(5),
							statistic: 'Maximum',
						}),
					threshold: iteratorAgeThreshold.toMilliseconds(),
					evaluationPeriods: 1,
					comparisonOperator:
						ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
					treatMissingData: TreatMissingData.NOT_BREACHING,
					actionsEnabled: true,
				},
			);
			iteratorAgeAlarm.addAlarmAction(new SnsAction(alarmTopic));
		}

		capiKey.grantRead(listener);
		listener.addEnvironment('CAPI_KEY_PARAMETER', capiKey.parameterName);

		const concurrency = CONCURRENCY[props.stage];

		const { queue: liveQueue, deadLetterQueue: liveDeadLetterQueue } =
			createQueueWithDLQ(this, 'EmbedderLive');
		// Backfill can take days, so only its DLQ is alarmed.
		const { queue: backfillQueue, deadLetterQueue: backfillDeadLetterQueue } =
			createQueueWithDLQ(this, 'EmbedderBackfill');

		if (alarmTopic) {
			createDeadLetterQueueAlarm(
				this,
				'EmbedderLive',
				liveDeadLetterQueue,
				alarmTopic,
			);
			createDeadLetterQueueAlarm(
				this,
				'EmbedderBackfill',
				backfillDeadLetterQueue,
				alarmTopic,
			);
			createQueueAgeAlarm(
				this,
				'EmbedderLive',
				liveQueue,
				alarmTopic,
				Duration.minutes(5),
			);
		}

		liveQueue.grantSendMessages(listener);
		listener.addEnvironment('LIVE_EMBEDDER_QUEUE_URL', liveQueue.queueUrl);

		// A single function fed by both queues, so throughput can be throttled at the function level
		const embedder = new GuLambdaFunction(this, 'TroveEmbedder', {
			...sharedLambdaProps('trove-embedder', props.stage),
			timeout: embedderTimeout,
			reservedConcurrentExecutions: concurrency.total,
			...(alarmTopic
				? {
						errorPercentageMonitoring: {
							snsTopicName: alarmTopic.topicName,
							toleratedErrorPercentage: 0,
						},
						throttlingMonitoring: {
							snsTopicName: alarmTopic.topicName,
							toleratedThrottlingCount: 0,
						},
					}
				: {}),
		});
		embedder.addToRolePolicy(marengoInvokeStatement);
		// Failed messages are reported individually, so only they are retried
		embedder.addEventSource(
			new SqsEventSource(liveQueue, {
				reportBatchItemFailures: true,
				maxConcurrency: concurrency.listener,
			}),
		);
		embedder.addEventSource(
			new SqsEventSource(backfillQueue, {
				reportBatchItemFailures: true,
				maxConcurrency: concurrency.backfill,
			}),
		);
		grantOpenSearch(this, embedder, 'write');

		// Backfill is a long-running Fargate task, wrapped by GuEcsTask in a Step Function.
		const backfillApp = 'trove-backfill';
		const vpc = GuVpc.fromIdParameter(this, 'Vpc');
		const backfill = new GuEcsTask(this, 'TroveBackfill', {
			app: backfillApp,
			vpc,
			subnets: GuVpc.subnetsFromParameterFixedNumber(this, {
				type: SubnetType.PRIVATE,
				app: backfillApp,
			}),
			// Outbound HTTPS only, which covers CAPI, SQS, ECR, SSM and CloudWatch Logs. Same as GuLoadBalancedApp:
			// https://github.com/guardian/cdk/blob/3781e814e4cc37bfa3c8c317f9d8dc316dc6b734/src/experimental/patterns/gu-load-balanced-app.ts#L770-L773
			securityGroups: [
				new GuHttpsEgressSecurityGroup(this, 'TroveBackfillSecurityGroup', {
					app: backfillApp,
					vpc,
				}),
			],
			containerConfiguration: {
				type: 'repository',
				repository: new GuRepository(this, 'TroveBackfillRepository', {
					name: `guardian/trove/${backfillApp}`,
				}),
				version: props.backfillImageDigest,
			},
			cpu: 256,
			memory: 512,
			taskTimeoutInMinutes: 7 * 24 * 60,
			enableDistributablePolicy: false,
			containerInsights: ContainerInsights.DISABLED,
			monitoringConfiguration: alarmTopic
				? { noMonitoring: false, snsTopicArn: alarmTopic.topicArn }
				: { noMonitoring: true },
			// The whole execution input as JSON, so its fields (dates, cursor) can all be optional. See trove-backfill's input.ts.
			environmentOverrides: [
				{
					name: 'BACKFILL_INPUT',
					value: JsonPath.jsonToString(JsonPath.entirePayload),
				},
			],
		});
		backfillQueue.grantSendMessages(backfill.taskDefinition.taskRole);
		backfill.containerDefinition.addEnvironment(
			'BACKFILL_EMBEDDER_QUEUE_URL',
			backfillQueue.queueUrl,
		);
		capiKey.grantRead(backfill.taskDefinition.taskRole);
		backfill.containerDefinition.addEnvironment(
			'CAPI_KEY_PARAMETER',
			capiKey.parameterName,
		);

		const apiApp = 'trove-api';
		const accessLogGroup = new LogGroup(this, 'TroveAPIAccessLogs', {
			retention: RetentionDays.TWO_WEEKS,
		});

		const troveApi = new GuApiLambda(this, 'TroveAPILambda', {
			...sharedLambdaProps('trove-api', props.stage),
			timeout: Duration.seconds(25), // Below API Gateway's default timeout
			monitoringConfiguration: alarmTopic
				? {
						snsTopicName: alarmTopic.topicName,
						http5xxAlarm: {
							tolerated5xxPercentage: 0,
							numberOfMinutesAboveThresholdBeforeAlarm: 1,
							okAction: true,
						},
					}
				: { noMonitoring: true },
			app: apiApp,
			api: {
				id: `trove-api-${this.stage}`,
				description: 'Trove API.',
				disableExecuteApiEndpoint: true,
				proxy: false,
				defaultMethodOptions: {
					apiKeyRequired: true,
				},
				deployOptions: {
					accessLogDestination: new LogGroupLogDestination(accessLogGroup),
					accessLogFormat: AccessLogFormat.custom(
						JSON.stringify({
							requestId: AccessLogField.contextRequestId(),
							ip: AccessLogField.contextIdentitySourceIp(),
							requestTime: AccessLogField.contextRequestTime(),
							httpMethod: AccessLogField.contextHttpMethod(),
							resourcePath: AccessLogField.contextResourcePath(),
							path: AccessLogField.contextPath(),
							status: AccessLogField.contextStatus(),
							protocol: AccessLogField.contextProtocol(),
							responseLength: AccessLogField.contextResponseLength(),
						}),
					),
				},
			},
			reservedConcurrentExecutions: 10,
		});

		const apiDomainName =
			this.stage === 'PROD'
				? 'trove.guardianapis.com'
				: `trove.${this.stage.toLowerCase()}.dev-guardianapis.com`;
		const apiDomain = troveApi.api.addDomainName('TroveAPIDomain', {
			domainName: apiDomainName,
			certificate: new GuCertificate(this, {
				app: apiApp,
				domainName: apiDomainName,
			}),
		});
		new GuCname(this, 'TroveAPIDNS', {
			app: apiApp,
			ttl: Duration.minutes(5),
			domainName: apiDomainName,
			resourceRecord: apiDomain.domainNameAliasDomainName,
		});

		// Read by https://github.com/guardian/waf to attach the CAPI account's primary WAF to the API
		new StringParameter(this, 'TroveAPIWafArnParameter', {
			parameterName: `/infosec/waf/services/${this.stage}/${apiApp}-api-gateway-arn`,
			description: `ARN of the Trove API Gateway stage in ${this.stage}, protected by guardian/waf`,
			stringValue: troveApi.api.deploymentStage.stageArn,
		});

		// Methods use the API's default integration (the Lambda alias).
		troveApi.api.root.addMethod('ANY');
		troveApi.api.root.addProxy();
		troveApi.api.root
			.addResource('healthcheck')
			.addMethod('GET', undefined, { apiKeyRequired: false });
		// Temporary PoC UI. The page itself is public, its API calls still need a key
		const demo = troveApi.api.root.addResource('demo', {
			defaultMethodOptions: { apiKeyRequired: false },
		});
		demo.addMethod('GET');
		demo.addProxy({ anyMethod: false }).addMethod('GET');

		const apiKeySecret = new Secret(this, 'TroveApiKeySecret', {
			secretName: apiKeySecretName(this.stack, this.stage),
			description: `API key for the Trove API in ${this.stage}`,
			generateSecretString: {
				excludePunctuation: true,
				passwordLength: 32,
			},
		});
		const apiKey = new ApiKey(this, 'TroveDeveloperApiKey', {
			apiKeyName: `trove-api-developer-${this.stage}`,
			description: `Trove API key for ${this.stage}`,
			value: apiKeySecret.secretValue.unsafeUnwrap(),
		});
		const usagePlan = new UsagePlan(this, 'TroveDeveloperApiUsagePlan', {
			name: `trove-api-developer-${this.stage}`,
			description: 'Low-usage developer plan for the Trove API.',
			apiStages: [
				{
					api: troveApi.api,
					stage: troveApi.api.deploymentStage,
				},
			],
			quota: {
				limit: 1000,
				period: Period.DAY,
			},
			throttle: {
				burstLimit: 20,
				rateLimit: 1,
			},
		});
		usagePlan.addApiKey(apiKey);

		// Temporary key for the demo UI, shared in links so treat it as public. Its own plan keeps it from using the developer quota
		const demoUsagePlan = new UsagePlan(this, 'TroveDemoApiUsagePlan', {
			name: `trove-api-demo-${this.stage}`,
			description: 'Temporary plan for the Trove demo UI.',
			apiStages: [
				{
					api: troveApi.api,
					stage: troveApi.api.deploymentStage,
				},
			],
			quota: {
				limit: 2000,
				period: Period.DAY,
			},
			throttle: {
				burstLimit: 20,
				rateLimit: 5,
			},
		});
		demoUsagePlan.addApiKey(
			new ApiKey(this, 'TroveDemoApiKey', {
				apiKeyName: `trove-api-demo-${this.stage}`,
				description: `Temporary Trove API key for the demo UI in ${this.stage}`,
			}),
		);

		if (['CODE', 'TEST'].includes(this.stage)) {
			// The shared CAPI key for running Trove locally, copied into the local AWS emulator
			const localCapiKey = StringParameter.fromStringParameterName(
				this,
				'TroveLocalCapiKey',
				`/LOCAL/${this.stack}/trove/capi-key`,
			);
			new GuDeveloperPolicy(this, 'TroveLocalRunPolicy', {
				grantId: 'newsroom-ai-trove-local-run',
				friendlyName: 'Run Trove locally',
				withoutPolicyChecks: true,
				statements: [
					marengoInvokeStatement,
					new PolicyStatement({
						effect: Effect.ALLOW,
						actions: ['ssm:GetParameter'],
						resources: [localCapiKey.parameterArn],
					}),
					new PolicyStatement({
						actions: [
							'secretsmanager:GetSecretValue',
							'secretsmanager:DescribeSecret',
						],
						resources: [
							apiKeySecret.secretArn,
							// The PROD secret lives in the PROD stack, so build its ARN by name.
							// Secrets Manager appends a random 6-character suffix to secret ARNs.
							this.formatArn({
								service: 'secretsmanager',
								resource: 'secret',
								resourceName: `${apiKeySecretName(this.stack, 'PROD')}-??????`,
								arnFormat: ArnFormat.COLON_RESOURCE_NAME,
							}),
						],
					}),
				],
			});
		}
		grantOpenSearch(this, troveApi, 'read');
		troveApi.addToRolePolicy(marengoInvokeStatement);
	}
}

function apiKeySecretName(stack: string, stage: string): string {
	return `/${stage}/${stack}/trove/api-dev-key`;
}

function createQueueWithDLQ(scope: GuStack, id: string) {
	const deadLetterQueue = new Queue(scope, `${id}DeadLetterQueue`, {
		retentionPeriod: Duration.days(14),
	});
	const queue = new Queue(scope, `${id}Queue`, {
		visibilityTimeout: embedderQueueVisibilityTimeout,
		deadLetterQueue: { queue: deadLetterQueue, maxReceiveCount: 3 },
	});

	return { queue, deadLetterQueue };
}

function createDeadLetterQueueAlarm(
	scope: GuStack,
	id: string,
	deadLetterQueue: Queue,
	alarmTopic: Topic,
): void {
	const deadLetterQueueAlarm = new Alarm(scope, `${id}DeadLetterQueueAlarm`, {
		alarmName: `${id} dead-letter queue has messages in ${scope.stage}`,
		alarmDescription: `${id} dead-letter queue has messages requiring attention in ${scope.stage}`,
		metric: deadLetterQueue.metricApproximateNumberOfMessagesVisible({
			period: Duration.minutes(1),
			statistic: 'Maximum',
		}),
		threshold: 1,
		evaluationPeriods: 1,
		comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
		treatMissingData: TreatMissingData.NOT_BREACHING,
		actionsEnabled: true,
	});
	deadLetterQueueAlarm.addAlarmAction(new SnsAction(alarmTopic));
}

function createQueueAgeAlarm(
	scope: GuStack,
	id: string,
	queue: Queue,
	alarmTopic: Topic,
	oldestMessageAgeThreshold: Duration,
): void {
	const queueAgeAlarm = new Alarm(scope, `${id}QueueAgeAlarm`, {
		alarmName: `${id} queue has old messages in ${scope.stage}`,
		alarmDescription: `${id} queue's oldest message exceeded ${oldestMessageAgeThreshold.toMinutes()} minutes in ${scope.stage}`,
		metric: queue.metricApproximateAgeOfOldestMessage({
			period: Duration.minutes(5),
			statistic: 'Maximum',
		}),
		threshold: oldestMessageAgeThreshold.toSeconds(),
		evaluationPeriods: 1,
		comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
		treatMissingData: TreatMissingData.NOT_BREACHING,
		actionsEnabled: true,
	});
	queueAgeAlarm.addAlarmAction(new SnsAction(alarmTopic));
}

function createAlarmTopic(scope: GuStack): Topic | undefined {
	if (!['PROD', 'TEST'].includes(scope.stage)) {
		return undefined;
	}
	const alarmSnsTopic = new Topic(scope, `trove-email-alarm-topic`);
	alarmSnsTopic.addSubscription(
		new EmailSubscription('ai.dev+alerts@guardian.co.uk'),
	);
	return alarmSnsTopic;
}
