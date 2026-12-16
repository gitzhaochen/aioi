import { App, Tags } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ClaimLocationStack } from '../lib/claim-location-stack';

const app = new App();

// Keep deployment configuration (alarm email, optional maps key) out of version
// control while still allowing the same command to deploy and destroy.
const localEnvFile = path.resolve(process.cwd(), '.env.local');
if (existsSync(localEnvFile)) process.loadEnvFile(localEnvFile);

const account = process.env.CDK_DEFAULT_ACCOUNT;
if (!account) {
  throw new Error(
    'AWS account could not be resolved. Configure credentials (for example "aws configure" or AWS SSO) before running CDK.',
  );
}

const alarmEmail =
  process.env.ALARM_EMAIL?.trim() || (app.node.tryGetContext('alarmEmail') as string | undefined);
if (!alarmEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alarmEmail)) {
  throw new Error('Set ALARM_EMAIL to a valid email address for alarms and the monthly budget.');
}

const stack = new ClaimLocationStack(app, 'ClaimLocationStack', {
  env: {
    // Pinned so the service and its logs stay in New Zealand.
    account,
    region: 'ap-southeast-6',
  },
  alarmEmail,
  description:
    'Claim location and repairer matching service (Next.js on Lambda, API Gateway HTTP API, NZ region)',
});

Tags.of(stack).add('Project', 'claim-location');
Tags.of(stack).add('Environment', 'home-task');

app.synth();
