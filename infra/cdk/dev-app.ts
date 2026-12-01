import {
	App,
	CfnOutput,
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
	ApplicationLoadBalancer,
	ApplicationProtocol,
	ListenerAction,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Secret as DatabaseSecret } from "aws-cdk-lib/aws-secretsmanager";
import { z } from "zod";

const app = new App();
const gatewayName = "zyk-go-gateway-dev";
const stack = new Stack(app, "GoGatewayDev", {
	env: { account: "181027096321", region: "us-east-2" },
	stackName: gatewayName,
});

const gatewayDev: unknown = app.node.tryGetContext("gatewayDev");
if (typeof gatewayDev !== "string") {
	throw new Error("Provide -c gatewayDev=<JSON> using the development inputs");
}
const securityGroupId = z.string().regex(/^sg-[0-9a-f]+$/);
const { bastionSecurityGroupId, databaseSecretArn, lambdaSecurityGroupId } = z
	.object({
		bastionSecurityGroupId: securityGroupId,
		databaseSecretArn: z
			.string()
			.regex(
				new RegExp(
					`^arn:aws:secretsmanager:${stack.region}:${stack.account}:secret:zyk-go-gateway/dev/database-[A-Za-z0-9]{6}$`
				)
			),
		lambdaSecurityGroupId: securityGroupId,
	})
	.parse(JSON.parse(gatewayDev));

const vpcId = "vpc-0dd311364b55f5288";
const vpc = Vpc.fromLookup(stack, "ExistingVpc", { vpcId });
const cluster = new Cluster(stack, "GoGatewayCluster", {
	clusterName: gatewayName,
	enableFargateCapacityProviders: true,
	vpc,
});

Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "dev");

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

const goPort = 8080;
const loadBalancerSecurityGroup = new SecurityGroup(
	stack,
	"GoAlbSecurityGroup",
	{
		description: "Internal Go ALB",
		vpc,
	}
);
loadBalancerSecurityGroup.addIngressRule(
	Peer.securityGroupId(lambdaSecurityGroupId),
	Port.tcp(80),
	"HTTP from API Lambda"
);
const bastion = Peer.securityGroupId(bastionSecurityGroupId);
loadBalancerSecurityGroup.addIngressRule(
	bastion,
	Port.tcp(80),
	"HTTP from bastion for verification"
);

const serviceSecurityGroup = new SecurityGroup(
	stack,
	"GoServiceSecurityGroup",
	{
		description: "Go service - ingress from internal ALB",
		vpc,
	}
);
serviceSecurityGroup.addIngressRule(
	loadBalancerSecurityGroup,
	Port.tcp(goPort),
	"HTTP from internal ALB"
);
const databaseIngress = new CfnSecurityGroupIngress(
	stack,
	"GoDatabaseIngress",
	{
		description: "PostgreSQL from Go gateway",
		fromPort: 5432,
		groupId: "sg-0578d2afdbc08dbc6",
		ipProtocol: "tcp",
		sourceSecurityGroupId: serviceSecurityGroup.securityGroupId,
		toPort: 5432,
	}
);

const ecsPrincipal = new ServicePrincipal("ecs-tasks.amazonaws.com", {
	conditions: {
		ArnLike: {
			"aws:SourceArn": stack.formatArn({ resource: "*", service: "ecs" }),
		},
		StringEquals: { "aws:SourceAccount": stack.account },
	},
});
const executionRole = new Role(stack, "GoExecutionRole", {
	assumedBy: ecsPrincipal,
});
const taskRole = new Role(stack, "GoTaskRole", { assumedBy: ecsPrincipal });
const repository = Repository.fromRepositoryName(
	stack,
	"GoRepository",
	"zyk-go-gateway"
);
const databaseSecret = DatabaseSecret.fromSecretCompleteArn(
	stack,
	"GoDatabaseSecret",
	databaseSecretArn
);
const logGroup = new LogGroup(stack, "GoLogGroup", {
	logGroupName: `/ecs/${gatewayName}`,
	removalPolicy: RemovalPolicy.DESTROY,
	retention: RetentionDays.TWO_WEEKS,
});
const taskDefinition = new FargateTaskDefinition(stack, "GoTaskDefinition", {
	cpu: 256,
	executionRole,
	family: gatewayName,
	memoryLimitMiB: 512,
	runtimePlatform: {
		cpuArchitecture: CpuArchitecture.ARM64,
		operatingSystemFamily: OperatingSystemFamily.LINUX,
	},
	taskRole,
});
taskDefinition.addContainer("GoGateway", {
	image: ContainerImage.fromEcrRepository(repository, "demo-002"),
	logging: LogDrivers.awsLogs({ logGroup, streamPrefix: "go" }),
	portMappings: [{ containerPort: goPort }],
	readonlyRootFilesystem: true,
	secrets: {
		DATABASE_URL: EcsSecret.fromSecretsManager(databaseSecret, "DATABASE_URL"),
	},
	stopTimeout: Duration.seconds(30),
});
const service = new FargateService(stack, "GoService", {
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
	serviceName: "go-gateway-dev",
	taskDefinition,
	vpcSubnets: { subnets: appSubnets },
});
service.node.addDependency(databaseIngress);

const loadBalancer = new ApplicationLoadBalancer(stack, "GoInternalAlb", {
	internetFacing: false,
	loadBalancerName: gatewayName,
	securityGroup: loadBalancerSecurityGroup,
	vpc,
	vpcSubnets: { subnets: appSubnets },
});
const listener = loadBalancer.addListener("Http", { open: false, port: 80 });
const targetGroup = listener.addTargets("GoTargets", {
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
});

const previewPort = 8081;
loadBalancerSecurityGroup.addIngressRule(
	bastion,
	Port.tcp(previewPort),
	"Preview HTTP from bastion for verification"
);
const previewListener = loadBalancer.addListener("PreviewHttp", {
	defaultAction: ListenerAction.fixedResponse(404, {
		contentType: "text/plain",
		messageBody: "Preview not found",
	}),
	open: false,
	port: previewPort,
	protocol: ApplicationProtocol.HTTP,
});

export const clusterNameOutput = new CfnOutput(stack, "ClusterName", {
	value: cluster.clusterName,
});
export const clusterArnOutput = new CfnOutput(stack, "ClusterArn", {
	value: cluster.clusterArn,
});
export const serviceNameOutput = new CfnOutput(stack, "ServiceName", {
	value: service.serviceName,
});
export const albDnsOutput = new CfnOutput(stack, "AlbDnsName", {
	value: loadBalancer.loadBalancerDnsName,
});
export const targetGroupArnOutput = new CfnOutput(stack, "TargetGroupArn", {
	value: targetGroup.targetGroupArn,
});
export const previewListenerArnOutput = new CfnOutput(
	stack,
	"PreviewListenerArn",
	{
		value: previewListener.listenerArn,
	}
);
export const albSecurityGroupIdOutput = new CfnOutput(
	stack,
	"AlbSecurityGroupId",
	{
		value: loadBalancerSecurityGroup.securityGroupId,
	}
);

app.synth();
