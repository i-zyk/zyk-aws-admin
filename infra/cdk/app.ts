import {
	App,
	CfnOutput,
	CfnParameter,
	Duration,
	Fn,
	RemovalPolicy,
	Stack,
	Tags,
} from "aws-cdk-lib";
import {
	CfnSecurityGroupIngress,
	Peer,
	Port,
	SecurityGroup,
	Vpc,
} from "aws-cdk-lib/aws-ec2";
import { Repository } from "aws-cdk-lib/aws-ecr";
import {
	AvailabilityZoneRebalancing,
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
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Secret as DatabaseSecret } from "aws-cdk-lib/aws-secretsmanager";
import { z } from "zod";

const app = new App();
const gatewayNetwork: unknown = app.node.tryGetContext("gatewayNetwork");
if (typeof gatewayNetwork !== "string") {
	throw new Error(
		"Provide -c gatewayNetwork=<JSON> using the base stack outputs"
	);
}
const subnetSchema = z.object({
	availabilityZone: z.string().regex(/^us-east-2[a-z]$/),
	routeTableId: z.string().regex(/^rtb-[0-9a-f]+$/),
	subnetId: z.string().regex(/^subnet-[0-9a-f]+$/),
});
const network = z
	.object({
		appSubnets: z
			.tuple([subnetSchema, subnetSchema])
			.refine(
				([first, second]) =>
					first.availabilityZone !== second.availabilityZone &&
					first.subnetId !== second.subnetId,
				"Expected two application subnets in different availability zones"
			),
		databaseSecurityGroupId: z.string().regex(/^sg-[0-9a-f]+$/),
		vpcId: z.string().regex(/^vpc-[0-9a-f]+$/),
	})
	.parse(JSON.parse(gatewayNetwork));
const gatewayName = "zyk-go-gateway-prod";

const stack = new Stack(app, "GoGatewayProd", {
	env: {
		account: "181027096321",
		region: "us-east-2",
	},
	stackName: gatewayName,
	terminationProtection: true,
});

// Explicit VPC attributes let CI synthesize the stack without AWS access.
const vpc = Vpc.fromVpcAttributes(stack, "ExistingVpc", {
	availabilityZones: network.appSubnets.map(
		(subnet) => subnet.availabilityZone
	),
	privateSubnetIds: network.appSubnets.map((subnet) => subnet.subnetId),
	privateSubnetRouteTableIds: network.appSubnets.map(
		(subnet) => subnet.routeTableId
	),
	vpcId: network.vpcId,
});
const appSubnets = vpc.privateSubnets;

const cluster = new Cluster(stack, "GoGatewayCluster", {
	clusterName: gatewayName,
	enableFargateCapacityProviders: true,
	vpc,
});

Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "prod");

const goPort = 8080;

const loadBalancerSecurityGroup = new SecurityGroup(
	stack,
	"GoAlbSecurityGroup",
	{
		allowAllOutbound: false,
		description: "Internal Go ALB",
		disableInlineRules: true,
		vpc,
	}
);

const apiLambdaSecurityGroup = Fn.importValue(
	"zyk-aws-admin-base-LambdaSecurityGroupId"
);
loadBalancerSecurityGroup.addIngressRule(
	Peer.securityGroupId(apiLambdaSecurityGroup),
	Port.tcp(80),
	"HTTP from API Lambda"
);

const serviceSecurityGroup = new SecurityGroup(
	stack,
	"GoServiceSecurityGroup",
	{
		allowAllOutbound: false,
		description: "Go service - ingress from internal ALB",
		disableInlineRules: true,
		vpc,
	}
);

serviceSecurityGroup.addIngressRule(
	loadBalancerSecurityGroup,
	Port.tcp(goPort),
	"HTTP from internal ALB"
);
const { databaseSecurityGroupId } = network;
loadBalancerSecurityGroup.addEgressRule(
	serviceSecurityGroup,
	Port.tcp(goPort),
	"HTTP to Go targets"
);
serviceSecurityGroup.addEgressRule(
	Peer.securityGroupId(databaseSecurityGroupId),
	Port.tcp(5432),
	"PostgreSQL to the shared RDS instance"
);
serviceSecurityGroup.addEgressRule(
	Peer.anyIpv4(),
	Port.tcp(443),
	"HTTPS for ECR, Secrets Manager and CloudWatch Logs"
);

// 向现有数据库安全组新增 Go 服务的访问规则。
const databaseIngress = new CfnSecurityGroupIngress(
	stack,
	"GoDatabaseIngress",
	{
		description: "PostgreSQL from Go gateway",
		fromPort: 5432,
		groupId: databaseSecurityGroupId,
		ipProtocol: "tcp",
		sourceSecurityGroupId: serviceSecurityGroup.securityGroupId,
		toPort: 5432,
	}
);

const ecsPrincipal = new ServicePrincipal("ecs-tasks.amazonaws.com", {
	conditions: {
		ArnLike: {
			"aws:SourceArn": stack.formatArn({
				resource: "*",
				service: "ecs",
			}),
		},
		StringEquals: {
			"aws:SourceAccount": stack.account,
		},
	},
});

const executionRole = new Role(stack, "GoExecutionRole", {
	assumedBy: ecsPrincipal,
});

const taskRole = new Role(stack, "GoTaskRole", {
	assumedBy: ecsPrincipal,
});

const repository = Repository.fromRepositoryName(
	stack,
	"GoRepository",
	"zyk-go-gateway"
);

const databaseSecretArn = new CfnParameter(stack, "DatabaseCredentialArn", {
	allowedPattern: `arn:aws:secretsmanager:${stack.region}:${stack.account}:secret:zyk-go-gateway/prod/database-[A-Za-z0-9]{6}`,
	description: "ARN of the isolated production gateway database credential",
	type: "String",
}).valueAsString;
const databaseSecret = DatabaseSecret.fromSecretCompleteArn(
	stack,
	"GoDatabaseSecret",
	databaseSecretArn
);
const imageDigest = new CfnParameter(stack, "ImageDigest", {
	allowedPattern: "sha256:[0-9a-f]{64}",
	description: "ECR image digest of the verified linux/arm64 build",
	type: "String",
});
const image = ContainerImage.fromRegistry(
	`${repository.repositoryUri}@${imageDigest.valueAsString}`
);

const logGroup = new LogGroup(stack, "GoLogGroup", {
	logGroupName: `/ecs/${gatewayName}`,
	removalPolicy: RemovalPolicy.RETAIN,
	retention: RetentionDays.ONE_MONTH,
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
	image,
	logging: LogDrivers.awsLogs({
		logGroup,
		streamPrefix: "go",
	}),
	portMappings: [{ containerPort: goPort }],
	readonlyRootFilesystem: true,
	secrets: {
		DATABASE_URL: EcsSecret.fromSecretsManager(databaseSecret, "DATABASE_URL"),
	},
	stopTimeout: Duration.seconds(30),
});

const service = new FargateService(stack, "GoService", {
	assignPublicIp: false,
	availabilityZoneRebalancing: AvailabilityZoneRebalancing.ENABLED,
	capacityProviderStrategies: [{ capacityProvider: "FARGATE", weight: 1 }],
	circuitBreaker: { rollback: true },
	cluster,
	desiredCount: 2,
	healthCheckGracePeriod: Duration.seconds(60),
	maxHealthyPercent: 150,
	minHealthyPercent: 100,
	platformVersion: FargatePlatformVersion.VERSION1_4,
	securityGroups: [serviceSecurityGroup],
	serviceName: "go-gateway-prod",
	taskDefinition,
	vpcSubnets: { subnets: appSubnets },
});

service.node.addDependency(databaseIngress);
repository.grantPull(executionRole).applyBefore(service);

const loadBalancer = new ApplicationLoadBalancer(stack, "GoInternalAlb", {
	internetFacing: false,
	loadBalancerName: gatewayName,
	securityGroup: loadBalancerSecurityGroup,
	vpc,
	vpcSubnets: { subnets: appSubnets },
});

const listener = loadBalancer.addListener("Http", {
	open: false,
	port: 80,
});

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

// The production SAM stack imports this export.
export const gatewayUrlOutput = new CfnOutput(stack, "GatewayUrl", {
	exportName: "zyk-go-gateway-prod-Url",
	value: `http://${loadBalancer.loadBalancerDnsName}`,
});

export const albSecurityGroupIdOutput = new CfnOutput(
	stack,
	"AlbSecurityGroupId",
	{ value: loadBalancerSecurityGroup.securityGroupId }
);

app.synth();
