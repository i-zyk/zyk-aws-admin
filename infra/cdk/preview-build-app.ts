import { readFileSync } from "node:fs";

import {
	App,
	CfnOutput,
	Duration,
	RemovalPolicy,
	Stack,
	Tags,
} from "aws-cdk-lib";
import { CfnProject } from "aws-cdk-lib/aws-codebuild";
import { Repository } from "aws-cdk-lib/aws-ecr";
import {
	Effect,
	PolicyStatement,
	Role,
	ServicePrincipal,
	User,
} from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import {
	BlockPublicAccess,
	Bucket,
	BucketEncryption,
} from "aws-cdk-lib/aws-s3";

const projectName = "zyk-aws-admin-preview-build";
const app = new App();
const stack = new Stack(app, "PreviewBuild", {
	env: { account: "181027096321", region: "us-east-2" },
	stackName: projectName,
});

Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "preview");

const bucket = new Bucket(stack, "PreviewBuildArtifacts", {
	blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
	encryption: BucketEncryption.S3_MANAGED,
	enforceSSL: true,
	lifecycleRules: [
		{
			expiration: Duration.days(7),
			noncurrentVersionExpiration: Duration.days(7),
			prefix: "source/",
		},
		{
			expiration: Duration.days(14),
			noncurrentVersionExpiration: Duration.days(7),
			prefix: "builds/",
		},
	],
	removalPolicy: RemovalPolicy.RETAIN,
	versioned: true,
});

const logs = new LogGroup(stack, "BuildLogs", {
	logGroupName: `/aws/codebuild/${projectName}`,
	removalPolicy: RemovalPolicy.DESTROY,
	retention: RetentionDays.ONE_WEEK,
});
const projectArn = stack.formatArn({
	resource: "project",
	resourceName: projectName,
	service: "codebuild",
});
const role = new Role(stack, "BuildRole", {
	assumedBy: new ServicePrincipal("codebuild.amazonaws.com", {
		conditions: {
			ArnEquals: { "aws:SourceArn": projectArn },
			StringEquals: { "aws:SourceAccount": stack.account },
		},
	}),
});
const sourceGrant = bucket.grantRead(role, "source/*");
const artifactGrant = bucket.grantPut(role, "builds/*");
const logGrant = logs.grantWrite(role);

const repository = Repository.fromRepositoryName(
	stack,
	"GoGatewayRepository",
	"zyk-go-gateway"
);
const repositoryGrant = repository.grantPullPush(role);
role.addToPolicy(
	new PolicyStatement({
		actions: ["ecr:DescribeImages"],
		resources: [repository.repositoryArn],
	})
);
role.addToPolicy(
	new PolicyStatement({
		actions: ["s3:GetBucketAcl", "s3:GetBucketLocation"],
		resources: [bucket.bucketArn],
	})
);

const project = new CfnProject(stack, "Project", {
	artifacts: {
		location: bucket.bucketName,
		name: "preview.zip",
		namespaceType: "BUILD_ID",
		packaging: "ZIP",
		path: "builds",
		type: "S3",
	},
	environment: {
		computeType: "BUILD_GENERAL1_MEDIUM",
		environmentVariables: [
			{ name: "IMAGE_REPOSITORY_URI", value: repository.repositoryUri },
		],
		image: "aws/codebuild/amazonlinux-aarch64-standard:4.0",
		privilegedMode: true,
		type: "ARM_CONTAINER",
	},
	logsConfig: {
		cloudWatchLogs: { groupName: logs.logGroupName, status: "ENABLED" },
	},
	name: projectName,
	queuedTimeoutInMinutes: 15,
	serviceRole: role.roleArn,
	source: {
		buildSpec: readFileSync(
			new URL("../preview/buildspec.yml", import.meta.url),
			"utf8"
		),
		location: `${bucket.bucketName}/source/preview.zip`,
		type: "S3",
	},
	timeoutInMinutes: 20,
});
sourceGrant.applyBefore(project);
artifactGrant.applyBefore(project);
logGrant.applyBefore(project);
repositoryGrant.applyBefore(project);

// Only the protected GitHub preview-build environment uses this build submitter.
const buildSubmitter = new User(stack, "BuildSubmitter", {
	path: "/zyk-aws-admin/preview/",
});
bucket.grantPut(buildSubmitter, "source/*");
buildSubmitter.addToPolicy(
	new PolicyStatement({
		actions: ["codebuild:StartBuild"],
		conditions: {
			StringLike: {
				"codebuild:source.location": `${bucket.bucketName}/source/*`,
			},
		},
		resources: [projectArn],
	})
);
buildSubmitter.addToPolicy(
	new PolicyStatement({
		actions: ["codebuild:StartBuild"],
		conditions: { Bool: { "codebuild:source.buildspec": "true" } },
		effect: Effect.DENY,
		resources: [projectArn],
	})
);
buildSubmitter.addToPolicy(
	new PolicyStatement({
		actions: ["codebuild:BatchGetBuilds"],
		resources: [projectArn],
	})
);

export const projectNameOutput = new CfnOutput(stack, "BuildProjectName", {
	value: project.ref,
});
export const artifactBucketOutput = new CfnOutput(stack, "BuildBucketName", {
	value: bucket.bucketName,
});
export const buildSubmitterOutput = new CfnOutput(stack, "BuildSubmitterName", {
	value: buildSubmitter.userName,
});

app.synth();
