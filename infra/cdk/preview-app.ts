import {
	App,
	CfnOutput,
	CfnParameter,
	Duration,
	RemovalPolicy,
	Stack,
	Tags,
} from "aws-cdk-lib";
import {
	CfnSecurityGroupIngress,
	Port,
	SecurityGroup,
	SubnetType,
	Vpc,
} from "aws-cdk-lib/aws-ec2";
import { Repository } from "aws-cdk-lib/aws-ecr";
import {
	Cluster,
	ContainerImage,
	CpuArchitecture,
	Secret as EcsSecret,
	FargatePlatformVersion,
	FargateService,
	FargateTaskDefinition,
	LogDrivers,
	OperatingSystemFamily,
} from "aws-cdk-lib/aws-ecs";
import {
	ApplicationListener,
	ApplicationListenerRule,
	ApplicationProtocol,
	ApplicationTargetGroup,
	ListenerCondition,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";

import { addPreviewApi } from "./preview-api";

const app = new App();
const releaseTemplate = app.node.tryGetContext("releaseTemplate") === "true";
const configuredPr = String(app.node.tryGetContext("previewPr") ?? "");
const prNumberPattern = "[1-9][0-9]{0,9}";
if (
	!(releaseTemplate || new RegExp(`^${prNumberPattern}$`).test(configuredPr))
) {
	throw new Error("Provide a valid PR number with -c previewPr=<number>");
}

const goPort = 8080;
const previewPort = 8081;
const stack = new Stack(
	app,
	releaseTemplate
		? "GoGatewayPreviewTemplate"
		: `GoGatewayPreview${configuredPr}`,
	{
		env: { account: "181027096321", region: "us-east-2" },
		stackName: releaseTemplate
			? "zyk-go-gateway-preview-template"
			: `zyk-go-gateway-pr-${configuredPr}`,
	}
);
const prNumber = releaseTemplate
	? new CfnParameter(stack, "PreviewPr", {
			allowedPattern: `^${prNumberPattern}$`,
			type: "String",
		}).valueAsString
	: configuredPr;
const previewId = `pr-${prNumber}`;
const previewIdPattern = `pr-${releaseTemplate ? prNumberPattern : configuredPr}`;
const serviceName = `go-gateway-${previewId}`;

Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "preview");
Tags.of(stack).add("PreviewId", previewId, {
	excludeResourceTypes: releaseTemplate ? ["aws:cdk:stack"] : [],
});

const listenerArn = new CfnParameter(stack, "PreviewListenerArn", {
	allowedPattern: `arn:aws:elasticloadbalancing:${stack.region}:${stack.account}:listener/app/zyk-go-gateway-dev/[0-9a-f]+/[0-9a-f]+`,
	type: "String",
});
const albSecurityGroupId = new CfnParameter(stack, "AlbSecurityGroupId", {
	type: "AWS::EC2::SecurityGroup::Id",
});
const rulePriority = new CfnParameter(stack, "RulePriority", {
	maxValue: 50_000,
	minValue: 1,
	type: "Number",
});
const databaseSecretArn = new CfnParameter(stack, "DatabaseCredentialArn", {
	allowedPattern: `arn:aws:secretsmanager:${stack.region}:${stack.account}:secret:zyk-go-gateway/${previewIdPattern}/database-[A-Za-z0-9]{6}`,
	type: "String",
});
const imageDigest = new CfnParameter(stack, "ImageDigest", {
	allowedPattern: "sha256:[0-9a-f]{64}",
	type: "String",
});

const vpcId = "vpc-0dd311364b55f5288";
const vpc = Vpc.fromLookup(stack, "ExistingVpc", { vpcId });
const appSubnetIds = new Set([
	"subnet-026d1d4c668fdac87",
	"subnet-0dde07298343b2f5f",
]);
const { subnets } = vpc.selectSubnets({
	subnetType: SubnetType.PRIVATE_WITH_EGRESS,
});
// Let CDK synthesize with its placeholder VPC before the first lookup.
const hasVpcLookup = vpc.vpcId === vpcId;
const appSubnets = hasVpcLookup
	? subnets.filter((subnet) => appSubnetIds.has(subnet.subnetId))
	: subnets;
if (hasVpcLookup && appSubnets.length !== appSubnetIds.size) {
	throw new Error("Expected both application private subnets");
}

const cluster = Cluster.fromClusterAttributes(stack, "SharedCluster", {
	clusterName: "zyk-go-gateway-dev",
	hasEc2Capacity: false,
	vpc,
});
const albSecurityGroup = SecurityGroup.fromSecurityGroupId(
	stack,
	"SharedAlbSecurityGroup",
	albSecurityGroupId.valueAsString,
	{ mutable: false }
);
const listener = ApplicationListener.fromApplicationListenerAttributes(
	stack,
	"SharedPreviewListener",
	{
		defaultPort: previewPort,
		listenerArn: listenerArn.valueAsString,
		securityGroup: albSecurityGroup,
	}
);
const serviceSecurityGroup = new SecurityGroup(stack, "ServiceSecurityGroup", {
	description: "Preview Go service - ingress from the internal ALB",
	vpc,
});
serviceSecurityGroup.addIngressRule(
	albSecurityGroup,
	Port.tcp(goPort),
	"HTTP from the internal ALB"
);
// AWS removes this individual rule when the preview stack is deleted.
const databaseIngress = new CfnSecurityGroupIngress(stack, "DatabaseIngress", {
	description: `PostgreSQL from Go gateway ${previewId}`,
	fromPort: 5432,
	groupId: "sg-0578d2afdbc08dbc6",
	ipProtocol: "tcp",
	sourceSecurityGroupId: serviceSecurityGroup.securityGroupId,
	toPort: 5432,
});

const ecsPrincipal = new ServicePrincipal("ecs-tasks.amazonaws.com", {
	conditions: {
		ArnLike: {
			"aws:SourceArn": stack.formatArn({ resource: "*", service: "ecs" }),
		},
		StringEquals: { "aws:SourceAccount": stack.account },
	},
});
const executionRole = new Role(stack, "ExecutionRole", {
	assumedBy: ecsPrincipal,
});
const taskRole = new Role(stack, "TaskRole", { assumedBy: ecsPrincipal });
const repository = Repository.fromRepositoryName(
	stack,
	"GoRepository",
	"zyk-go-gateway"
);
const databaseSecret = Secret.fromSecretCompleteArn(
	stack,
	"DatabaseSecret",
	databaseSecretArn.valueAsString
);
const logGroup = new LogGroup(stack, "LogGroup", {
	logGroupName: `/ecs/zyk-${serviceName}`,
	removalPolicy: RemovalPolicy.DESTROY,
	retention: RetentionDays.ONE_WEEK,
});
const taskDefinition = new FargateTaskDefinition(stack, "TaskDefinition", {
	cpu: 256,
	executionRole,
	family: `zyk-${serviceName}`,
	memoryLimitMiB: 512,
	runtimePlatform: {
		cpuArchitecture: CpuArchitecture.ARM64,
		operatingSystemFamily: OperatingSystemFamily.LINUX,
	},
	taskRole,
});
taskDefinition.addContainer("GoGateway", {
	image: ContainerImage.fromRegistry(
		`${repository.repositoryUri}@${imageDigest.valueAsString}`
	),
	logging: LogDrivers.awsLogs({ logGroup, streamPrefix: "go" }),
	portMappings: [{ containerPort: goPort }],
	readonlyRootFilesystem: true,
	secrets: {
		DATABASE_URL: EcsSecret.fromSecretsManager(databaseSecret, "DATABASE_URL"),
	},
	stopTimeout: Duration.seconds(30),
});
const pullGrant = repository.grantPull(executionRole);

const service = new FargateService(stack, "Service", {
	assignPublicIp: false,
	capacityProviderStrategies: [{ capacityProvider: "FARGATE", weight: 1 }],
	circuitBreaker: { rollback: true },
	cluster,
	desiredCount: 1,
	healthCheckGracePeriod: Duration.seconds(60),
	maxHealthyPercent: 200,
	minHealthyPercent: 100,
	platformVersion: FargatePlatformVersion.VERSION1_4,
	securityGroups: [serviceSecurityGroup],
	serviceName,
	taskDefinition,
	vpcSubnets: { subnets: appSubnets },
});
service.node.addDependency(databaseIngress);
pullGrant.applyBefore(service);

const targetGroup = new ApplicationTargetGroup(stack, "PreviewTargets", {
	deregistrationDelay: Duration.seconds(30),
	healthCheck: {
		healthyHttpCodes: "200",
		interval: Duration.seconds(30),
		path: "/ready",
		timeout: Duration.seconds(5),
	},
	port: goPort,
	protocol: ApplicationProtocol.HTTP,
	targets: [service],
	vpc,
});

// The ALB's default action handles requests with missing or unknown preview IDs.
const rule = new ApplicationListenerRule(stack, "PreviewRule", {
	conditions: [ListenerCondition.httpHeader("X-Preview-Id", [previewId])],
	listener,
	priority: rulePriority.valueAsNumber,
	targetGroups: [targetGroup],
});
service.node.addDependency(rule);

export const targetGroupArnOutput = new CfnOutput(stack, "TargetGroupArn", {
	value: targetGroup.targetGroupArn,
});
export const serviceNameOutput = new CfnOutput(stack, "ServiceName", {
	value: service.serviceName,
});
export const previewIdOutput = new CfnOutput(stack, "PreviewId", {
	value: previewId,
});

addPreviewApi(stack, {
	albSecurityGroup,
	appSubnets,
	previewId,
	previewIdPattern,
	previewPort,
	releaseTemplate,
	routingPriority: rulePriority.valueAsNumber,
	vpc,
});

app.synth();
