import path from 'node:path';
import { fileURLToPath } from 'node:url';
import packageJson from '../../package.json';
import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lambdaAssetPath = path.join(repoRoot, '.next', 'standalone');

const REGION = 'ap-southeast-6';
const FUNCTION_NAME = 'claim-location-api';
const API_NAME = 'claim-location-api';
const LOG_RETENTION_DAYS = logs.RetentionDays.TWO_WEEKS;
const MONTHLY_BUDGET_USD = 5;
const API_THROTTLE_RATE_PER_SECOND = 30;
const API_THROTTLE_BURST = 50;
const RATE_LIMIT_REQUESTS_PER_MINUTE = 30;
const RATE_LIMIT_BURST = 10;

export interface ClaimLocationStackProps extends StackProps {
  readonly alarmEmail: string;
}

function environmentForLambda(): Record<string, string> {
  const environment: Record<string, string> = {
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    APP_VERSION: packageJson.version,
    DATA_DIR: '/var/task/data',
    ZONE_TIE_BREAK: process.env.ZONE_TIE_BREAK ?? 'area',
    RATE_LIMIT_REQUESTS_PER_MINUTE:
      process.env.RATE_LIMIT_REQUESTS_PER_MINUTE ?? String(RATE_LIMIT_REQUESTS_PER_MINUTE),
    RATE_LIMIT_BURST: process.env.RATE_LIMIT_BURST ?? String(RATE_LIMIT_BURST),
  };

  const optional = [
    'GOOGLE_MAPS_EMBED_API_KEY',
    'ALLOWED_ORIGINS',
    'LINZ_ADDRESS_QUERY_URL',
    'LOG_LEVEL',
  ];
  for (const key of optional) {
    const value = process.env[key]?.trim();
    if (value) environment[key] = value;
  }
  return environment;
}

export class ClaimLocationStack extends Stack {
  constructor(scope: Construct, id: string, props: ClaimLocationStackProps) {
    super(scope, id, props);

    if (this.region !== REGION) {
      throw new Error(`This stack is pinned to ${REGION}; got ${this.region}.`);
    }

    const logGroup = new logs.LogGroup(this, 'AppLogGroup', {
      logGroupName: `/aws/lambda/${FUNCTION_NAME}`,
      retention: LOG_RETENTION_DAYS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Runtime role: the function serves HTTPS and reads bundled data files. It
    // has no AWS service dependencies except writing its own logs. The scoped
    // log-stream wildcard is required because Lambda creates streams dynamically.
    const executionRole = new iam.Role(this, 'AppExecutionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Least-privilege execution role for the claim location Lambda',
    });
    logGroup.grantWrite(executionRole);

    const fn = new lambda.Function(this, 'AppFunction', {
      functionName: FUNCTION_NAME,
      description: 'Next.js claim location API and web UI',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'handler.handler',
      code: lambda.Code.fromAsset(lambdaAssetPath),
      memorySize: 512,
      timeout: Duration.seconds(15),
      environment: environmentForLambda(),
      role: executionRole,
      logGroup,
      tracing: lambda.Tracing.DISABLED,
    });
    fn.node.addDependency(logGroup);

    const integration = new HttpLambdaIntegration('NextIntegration', fn, {
      payloadFormatVersion: apigwv2.PayloadFormatVersion.VERSION_2_0,
    });

    const api = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: API_NAME,
      description: 'Claim location and repairer matching HTTP API',
      defaultIntegration: integration,
      createDefaultStage: false,
    });

    // Global throttle is the hard abuse backstop; the app adds a per-client
    // token bucket. $default stage keeps the URL simple for the UI and curl.
    const stage = new apigwv2.HttpStage(this, 'DefaultStage', {
      httpApi: api,
      stageName: '$default',
      autoDeploy: true,
      description: 'Default stage with global throttling',
      throttle: {
        rateLimit: API_THROTTLE_RATE_PER_SECOND,
        burstLimit: API_THROTTLE_BURST,
      },
    });

    const alarmTopic = new sns.Topic(this, 'AlarmTopic', {
      displayName: 'Claim location service alarms',
    });
    alarmTopic.addSubscription(new EmailSubscription(props.alarmEmail));
    // CloudWatch publishes alarm actions as a service principal, even in the
    // same account. Scope it to this account's alarms.
    alarmTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchAlarmsToPublish',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [alarmTopic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
        },
      }),
    );

    const notify = new cloudwatchActions.SnsAction(alarmTopic);

    const lambdaErrors = new cloudwatch.Alarm(this, 'LambdaErrorsAlarm', {
      alarmName: 'claim-location-lambda-errors',
      alarmDescription:
        'Unhandled Lambda/init errors. The handler catches expected domain errors, so this is a code/runtime fault signal.',
      metric: fn.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 5,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    lambdaErrors.addAlarmAction(notify);

    const apiServerErrors = new cloudwatch.Alarm(this, 'Api5xxAlarm', {
      alarmName: 'claim-location-api-5xx',
      alarmDescription:
        'API Gateway 5xx responses, including intentional 503s when the address provider is unavailable.',
      metric: stage.metricServerError({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 5,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    apiServerErrors.addAlarmAction(notify);

    // A rate-limit signal is the abuse/storm canary. Each warn log increments
    // one custom metric; only the 30 rps that pass API Gateway reach the app.
    new logs.MetricFilter(this, 'RateLimitedMetricFilter', {
      logGroup,
      filterPattern: logs.FilterPattern.stringValue('$.message', '=', 'locate_rate_limited'),
      metricNamespace: 'ClaimLocation',
      metricName: 'RateLimitedRequests',
      metricValue: '1',
      defaultValue: 0,
    });
    const rateLimitedMetric = new cloudwatch.Metric({
      namespace: 'ClaimLocation',
      metricName: 'RateLimitedRequests',
      statistic: 'Sum',
      period: Duration.minutes(5),
    });

    const rateLimitedAlarm = new cloudwatch.Alarm(this, 'RateLimitedAlarm', {
      alarmName: 'claim-location-rate-limited',
      alarmDescription:
        'More than 100 app-level rate-limit rejections in 5 minutes. This is the abuse/storm canary.',
      metric: rateLimitedMetric,
      threshold: 100,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    rateLimitedAlarm.addAlarmAction(notify);

    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'claim-location-monthly-usd-5',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: MONTHLY_BUDGET_USD, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        ...[50, 80, 100].map((threshold) => ({
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alarmEmail }],
        })),
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alarmEmail }],
        },
      ],
    });

    new CfnOutput(this, 'ApiUrl', {
      value: stage.url,
      description: 'Front end and API base URL (HTTPS only)',
    });
    new CfnOutput(this, 'ApiHostname', {
      value: Fn.select(2, Fn.split('/', stage.url)),
      description:
        'Hostname to add to the Google Maps Embed browser key HTTP-referrer restrictions',
    });
    new CfnOutput(this, 'HealthUrl', {
      value: `${stage.url}v1/health`,
      description: 'Health check endpoint',
    });
    new CfnOutput(this, 'LocateUrl', {
      value: `${stage.url}v1/locate`,
      description: 'POST endpoint for address lookups',
    });
    new CfnOutput(this, 'AlarmTopicArn', {
      value: alarmTopic.topicArn,
      description: 'SNS topic for alarms (confirm the email subscription)',
    });
  }
}
