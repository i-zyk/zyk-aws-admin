import path from "node:path";

import {
	App,
	ArnFormat,
	CfnOutput,
	CfnParameter,
	Duration,
	RemovalPolicy,
	Stack,
	Tags,
} from "aws-cdk-lib";
import {
	CfnSecurityGroupIngress,
	Peer,
	Port,
	SecurityGroup,
	SubnetType,
	Vpc,
} from "aws-cdk-lib/aws-ec2";
import { Repository } from "aws-cdk-lib/aws-ecr";
import { PolicyStatement, User } from "aws-cdk-lib/aws-iam";
import {
	Code,
	Function as LambdaFunction,
	Runtime,
} from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Bucket } from "aws-cdk-lib/aws-s3";
import { Asset } from "aws-cdk-lib/aws-s3-assets";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";

const name = "zyk-aws-admin-preview-release";
const buildProject = "zyk-aws-admin-preview-build";
const app = new App();
const stack = new Stack(app, "PreviewRelease", {
	env: { account: "181027096321", region: "us-east-2" },
	stackName: name,
});
Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "preview");

const bucketName = new CfnParameter(stack, "BuildBucketName", {
	allowedPattern: "zyk-aws-admin-preview-bui-[a-z0-9-]+",
	type: "String",
});
const bucket = Bucket.fromBucketName(
	stack,
	"PreviewBuildArtifacts",
	bucketName.valueAsString
);
const previewTemplatePath = process.env.PREVIEW_STACK_TEMPLATE_PATH;
const databaseAssetPath = process.env.PREVIEW_DATABASE_ASSET_PATH;
if (!(previewTemplatePath && databaseAssetPath)) {
	throw new Error(
		"Use infra/preview/deploy-release.sh to package the release stack"
	);
}
const template = new Asset(stack, "TrustedPreviewTemplate", {
	path: previewTemplatePath,
});
const provisionerSecret = Secret.fromSecretCompleteArn(
	stack,
	"DatabaseProvisionerCredential",
	new CfnParameter(stack, "ProvisionerCredentialArn", {
		allowedPattern:
			"arn:aws:secretsmanager:us-east-2:181027096321:secret:zyk-aws-admin/preview/database-provisioner-[A-Za-z0-9]{6}",
		type: "String",
	}).valueAsString
);
const vpcId = "vpc-0dd311364b55f5288";
const vpc = Vpc.fromLookup(stack, "ExistingVpc", { vpcId });
const provisionerSubnetIds = new Set([
	"subnet-026d1d4c668fdac87",
	"subnet-0dde07298343b2f5f",
]);
const { subnets } = vpc.selectSubnets({
	subnetType: SubnetType.PRIVATE_WITH_EGRESS,
});
// Let CDK synthesize with its placeholder VPC before the first lookup.
const hasVpcLookup = vpc.vpcId === vpcId;
const provisionerSubnets = hasVpcLookup
	? subnets.filter((subnet) => provisionerSubnetIds.has(subnet.subnetId))
	: subnets;
if (hasVpcLookup && provisionerSubnets.length !== provisionerSubnetIds.size) {
	throw new Error("Expected both preview provisioner subnets");
}
const databaseSecurityGroupId = "sg-0578d2afdbc08dbc6";
const databaseSecurityGroup = SecurityGroup.fromSecurityGroupId(
	stack,
	"DatabaseSecurityGroup",
	databaseSecurityGroupId,
	{ mutable: false }
);
const provisionerSecurityGroup = new SecurityGroup(
	stack,
	"DatabaseProvisionerSecurityGroup",
	{ allowAllOutbound: false, vpc }
);
provisionerSecurityGroup.addEgressRule(databaseSecurityGroup, Port.tcp(5432));
provisionerSecurityGroup.addEgressRule(Peer.anyIpv4(), Port.tcp(443));
const provisionerIngress = new CfnSecurityGroupIngress(
	stack,
	"DatabaseProvisionerIngress",
	{
		description: "PostgreSQL from the preview database provisioner",
		fromPort: 5432,
		groupId: databaseSecurityGroupId,
		ipProtocol: "tcp",
		sourceSecurityGroupId: provisionerSecurityGroup.securityGroupId,
		toPort: 5432,
	}
);
const provisionerLogs = new LogGroup(stack, "DatabaseProvisionerLogs", {
	removalPolicy: RemovalPolicy.DESTROY,
	retention: RetentionDays.ONE_WEEK,
});
const provisioner = new LambdaFunction(stack, "DatabaseProvisioner", {
	code: Code.fromAsset(databaseAssetPath),
	environment: {
		DATABASE_HOST: new CfnParameter(stack, "DatabaseHost", {
			allowedPattern: "[a-z0-9.-]+[.]us-east-2[.]rds[.]amazonaws[.]com",
			type: "String",
		}).valueAsString,
		DATABASE_PROVISIONER_SECRET: provisionerSecret.secretArn,
	},
	handler: "handler.handler",
	logGroup: provisionerLogs,
	runtime: Runtime.PYTHON_3_13,
	securityGroups: [provisionerSecurityGroup],
	timeout: Duration.seconds(55),
	vpc,
	vpcSubnets: { subnets: provisionerSubnets },
});
provisioner.node.addDependency(provisionerIngress);
provisionerSecret.grantRead(provisioner);
const previewSecretArn = (resourceName: string) =>
	stack.formatArn({
		arnFormat: ArnFormat.COLON_RESOURCE_NAME,
		resource: "secret",
		resourceName,
		service: "secretsmanager",
	});
const databaseSecrets = [
	previewSecretArn("zyk-aws-admin/pr-*/app-*"),
	previewSecretArn("zyk-go-gateway/pr-*/database-*"),
];
provisioner.addToRolePolicy(
	new PolicyStatement({
		actions: [
			"secretsmanager:CreateSecret",
			"secretsmanager:DescribeSecret",
			"secretsmanager:GetSecretValue",
			"secretsmanager:TagResource",
		],
		resources: databaseSecrets,
	})
);
provisioner.addToRolePolicy(
	new PolicyStatement({
		actions: ["secretsmanager:DeleteSecret"],
		conditions: {
			StringEquals: {
				"secretsmanager:ResourceTag/ManagedBy": "zyk-aws-admin-preview",
			},
		},
		resources: databaseSecrets,
	})
);
const stackRoleArn = stack.formatArn({
	arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
	region: "",
	resource: "role",
	resourceName: `cdk-hnb659fds-cfn-exec-role-${stack.account}-${stack.region}`,
	service: "iam",
});
const previewListenerArn = new CfnParameter(stack, "PreviewListenerArn", {
	type: "String",
});
const previewAlbDns = new CfnParameter(stack, "PreviewAlbDns", {
	type: "String",
});
const previewAlbSecurityGroupId = new CfnParameter(
	stack,
	"AlbSecurityGroupId",
	{
		type: "AWS::EC2::SecurityGroup::Id",
	}
);
const previewApiDomainArn = new CfnParameter(stack, "PreviewApiDomainArn", {
	type: "String",
});
const logGroup = new LogGroup(stack, "ReleaseLogs", {
	logGroupName: `/aws/lambda/${name}`,
	removalPolicy: RemovalPolicy.DESTROY,
	retention: RetentionDays.ONE_WEEK,
});
const releaseSource = path.resolve(import.meta.dirname, "../preview/release");
const broker = new LambdaFunction(stack, "ReleaseBroker", {
	code: Code.fromAsset(releaseSource, { exclude: ["__pycache__", "*.pyc"] }),
	environment: {
		ARTIFACT_BUCKET: bucket.bucketName,
		DATABASE_PROVISIONER: provisioner.functionName,
		PREVIEW_ALB_DNS: previewAlbDns.valueAsString,
		PREVIEW_ALB_SECURITY_GROUP_ID: previewAlbSecurityGroupId.valueAsString,
		PREVIEW_API_DOMAIN_ARN: previewApiDomainArn.valueAsString,
		PREVIEW_LISTENER_ARN: previewListenerArn.valueAsString,
		PREVIEW_STACK_ROLE_ARN: stackRoleArn,
		PREVIEW_STACK_TEMPLATE_URL: template.httpUrl,
	},
	functionName: name,
	handler: "handler.handler",
	logGroup,
	memorySize: 1024,
	runtime: Runtime.PYTHON_3_13,
	timeout: Duration.seconds(115),
});
const previewStackArn = stack.formatArn({
	arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
	resource: "stack",
	resourceName: "zyk-go-gateway-pr-*/*",
	service: "cloudformation",
});
const repository = Repository.fromRepositoryName(
	stack,
	"GoGatewayRepository",
	"zyk-go-gateway"
);
bucket.grantRead(broker, "builds/*");
bucket.grantPut(broker, "releases/*");
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["s3:GetObject"],
		resources: [template.bucket.arnForObjects(template.s3ObjectKey)],
	})
);
provisioner.grantInvoke(broker);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["cloudformation:DescribeStacks", "cloudformation:UpdateStack"],
		resources: [previewStackArn],
	})
);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["cloudformation:CreateStack"],
		conditions: {
			ArnEquals: { "cloudformation:RoleArn": stackRoleArn },
			StringEquals: { "cloudformation:TemplateUrl": template.httpUrl },
		},
		resources: [previewStackArn],
	})
);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["iam:PassRole"],
		conditions: {
			StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" },
		},
		resources: [stackRoleArn],
	})
);
const signerUserArn = stack.formatArn({
	arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
	region: "",
	resource: "user",
	resourceName:
		"zyk-aws-admin/preview/zyk-go-gateway-pr-*-PreviewWorkerSigner*",
	service: "iam",
});
const workerSecret = previewSecretArn("zyk-aws-admin/pr-*/worker-*");
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["iam:CreateAccessKey", "iam:DeleteAccessKey"],
		resources: [signerUserArn],
	})
);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: [
			"secretsmanager:CreateSecret",
			"secretsmanager:DescribeSecret",
			"secretsmanager:TagResource",
		],
		resources: [workerSecret],
	})
);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["codebuild:BatchGetBuilds"],
		resources: [
			stack.formatArn({
				resource: "project",
				resourceName: buildProject,
				service: "codebuild",
			}),
		],
	})
);
broker.addToRolePolicy(
	new PolicyStatement({
		actions: ["ecr:DescribeImages"],
		resources: [repository.repositoryArn],
	})
);

const submitter = new User(stack, "ReleaseSubmitter", {
	path: "/zyk-aws-admin/preview/",
});
broker.grantInvoke(submitter);
bucket.grantRead(submitter, "builds/*");
submitter.addToPolicy(
	new PolicyStatement({
		actions: ["cloudformation:DescribeStacks"],
		resources: [previewStackArn],
	})
);

const cleanupName = "zyk-aws-admin-preview-cleanup";
const cleanup = new LambdaFunction(stack, "CleanupBroker", {
	code: Code.fromAsset(releaseSource, { exclude: ["__pycache__", "*.pyc"] }),
	environment: { DATABASE_PROVISIONER: provisioner.functionName },
	functionName: cleanupName,
	handler: "cleanup.handler",
	logGroup: new LogGroup(stack, "CleanupLogs", {
		logGroupName: `/aws/lambda/${cleanupName}`,
		removalPolicy: RemovalPolicy.DESTROY,
		retention: RetentionDays.ONE_WEEK,
	}),
	memorySize: 256,
	runtime: Runtime.PYTHON_3_13,
	timeout: Duration.seconds(90),
});
provisioner.grantInvoke(cleanup);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["lambda:UpdateFunctionConfiguration"],
		resources: [
			stack.formatArn({
				arnFormat: ArnFormat.COLON_RESOURCE_NAME,
				resource: "function",
				resourceName: "zyk-aws-admin-api-pr-*-migrate",
				service: "lambda",
			}),
		],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: [
			"cloudformation:DescribeStacks",
			"cloudformation:ListStackResources",
		],
		resources: [previewStackArn],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["ec2:DescribeNetworkInterfaces"],
		conditions: { StringEquals: { "aws:RequestedRegion": stack.region } },
		resources: ["*"],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["ec2:DeleteNetworkInterface"],
		conditions: {
			ArnEquals: {
				"ec2:Subnet": provisionerSubnets.map((subnet) =>
					stack.formatArn({
						arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
						resource: "subnet",
						resourceName: subnet.subnetId,
						service: "ec2",
					})
				),
				"ec2:Vpc": stack.formatArn({
					arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
					resource: "vpc",
					resourceName: vpc.vpcId,
					service: "ec2",
				}),
			},
		},
		resources: [
			stack.formatArn({
				arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
				resource: "network-interface",
				resourceName: "*",
				service: "ec2",
			}),
		],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["cloudformation:DeleteStack"],
		conditions: {
			StringEquals: {
				"aws:ResourceTag/Environment": "preview",
				"aws:ResourceTag/Project": "zyk-aws-admin",
			},
		},
		resources: [previewStackArn],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["iam:DeleteAccessKey", "iam:ListAccessKeys"],
		resources: [signerUserArn],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["secretsmanager:DescribeSecret"],
		resources: [workerSecret],
	})
);
cleanup.addToRolePolicy(
	new PolicyStatement({
		actions: ["secretsmanager:DeleteSecret"],
		conditions: {
			StringEquals: {
				"secretsmanager:ResourceTag/ManagedBy": "zyk-aws-admin-preview",
			},
		},
		resources: [workerSecret],
	})
);

const cleanupSubmitter = new User(stack, "CleanupSubmitter", {
	path: "/zyk-aws-admin/preview/",
});
cleanup.grantInvoke(cleanupSubmitter);
cleanupSubmitter.addToPolicy(
	new PolicyStatement({
		actions: ["cloudformation:DescribeStacks"],
		resources: [previewStackArn],
	})
);
submitter.addToPolicy(
	new PolicyStatement({
		actions: ["secretsmanager:GetSecretValue"],
		resources: [workerSecret],
	})
);

export const bucketOutput = new CfnOutput(stack, "ReleaseBucketName", {
	exportName: "zyk-aws-admin-preview-release-bucket",
	value: bucket.bucketName,
});
export const brokerOutput = new CfnOutput(stack, "ReleaseFunctionName", {
	value: broker.functionName,
});
export const submitterOutput = new CfnOutput(stack, "ReleaseSubmitterName", {
	value: submitter.userName,
});
export const cleanupSubmitterOutput = new CfnOutput(
	stack,
	"CleanupSubmitterName",
	{
		value: cleanupSubmitter.userName,
	}
);

app.synth();
