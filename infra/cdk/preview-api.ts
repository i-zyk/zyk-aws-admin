import path from "node:path";

import {
	CfnCondition,
	CfnOutput,
	CfnParameter,
	CustomResource,
	Duration,
	Fn,
	RemovalPolicy,
	type Stack,
} from "aws-cdk-lib";
import {
	AuthorizationType,
	EndpointType,
	LambdaIntegration,
	RestApi,
} from "aws-cdk-lib/aws-apigateway";
import { CfnRoutingRule } from "aws-cdk-lib/aws-apigatewayv2";
import {
	CfnSecurityGroupIngress,
	type ISecurityGroup,
	type ISubnet,
	type IVpc,
	Peer,
	Port,
	SecurityGroup,
} from "aws-cdk-lib/aws-ec2";
import {
	ManagedPolicy,
	PolicyStatement,
	Role,
	ServicePrincipal,
	User,
} from "aws-cdk-lib/aws-iam";
import {
	Architecture,
	CfnFunction,
	Code,
	Function as LambdaFunction,
	Runtime,
} from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Bucket } from "aws-cdk-lib/aws-s3";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";

interface PreviewApiProps {
	albSecurityGroup: ISecurityGroup;
	appSubnets: ISubnet[];
	previewId: string;
	previewIdPattern: string;
	previewPort: number;
	releaseTemplate: boolean;
	routingPriority: number;
	vpc: IVpc;
}

function configureReleaseArtifact(
	stack: Stack,
	previewIdPattern: string,
	releaseTemplate: boolean,
	assetPath: string,
	prefix: string
) {
	const bucket = Fn.importValue("zyk-aws-admin-preview-release-bucket");
	const key = new CfnParameter(stack, `${prefix}ReleaseCodeKey`, {
		allowedPattern: releaseTemplate
			? `^releases/${previewIdPattern}/[0-9a-f]{64}[.]zip$`
			: `^bootstrap$|^releases/${previewIdPattern}/[0-9a-f]{64}[.]zip$`,
		default: releaseTemplate ? undefined : "bootstrap",
		type: "String",
	});
	const releaseKey = key.valueAsString;
	if (releaseTemplate) {
		return {
			attach: (_destination: LambdaFunction) => undefined,
			code: Code.fromBucket(
				Bucket.fromBucketName(stack, `${prefix}ReleaseBucket`, bucket),
				releaseKey
			),
			releaseKey,
		};
	}
	const enabled = new CfnCondition(stack, `Has${prefix}ReleaseCode`, {
		expression: Fn.conditionNot(Fn.conditionEquals(releaseKey, "bootstrap")),
	});
	return {
		attach(destination: LambdaFunction) {
			const resource = destination.node.defaultChild;
			if (!(resource instanceof CfnFunction)) {
				throw new Error("Expected a CloudFormation Lambda function");
			}
			const { code } = resource;
			if (!("s3Bucket" in code && code.s3Bucket && code.s3Key)) {
				throw new Error("Expected a Lambda asset in S3");
			}
			// Keep the CDK asset fallback for manually deployed stacks.
			resource.addPropertyOverride(
				"Code.S3Bucket",
				Fn.conditionIf(enabled.logicalId, bucket, code.s3Bucket)
			);
			resource.addPropertyOverride(
				"Code.S3Key",
				Fn.conditionIf(enabled.logicalId, releaseKey, code.s3Key)
			);
			return code.s3Key;
		},
		code: Code.fromAsset(assetPath),
		releaseKey,
	};
}

export function addPreviewApi(
	stack: Stack,
	{
		albSecurityGroup,
		appSubnets,
		previewId,
		previewIdPattern,
		previewPort,
		releaseTemplate,
		routingPriority,
		vpc,
	}: PreviewApiProps
) {
	const apiName = `zyk-aws-admin-api-${previewId}`;
	const previewAlbDns = new CfnParameter(stack, "PreviewAlbDns", {
		allowedPattern: `internal-zyk-go-gateway-dev-[0-9]+[.]${stack.region}[.]elb[.]amazonaws[.]com`,
		type: "String",
	});
	const previewSiteUrl = new CfnParameter(stack, "PreviewSiteUrl", {
		allowedPattern: "https://[a-z0-9.-]+",
		type: "String",
	});
	const appCredentialArn = new CfnParameter(stack, "AppCredentialArn", {
		allowedPattern: `arn:aws:secretsmanager:${stack.region}:${stack.account}:secret:zyk-aws-admin/${previewIdPattern}/app-[A-Za-z0-9]{6}`,
		type: "String",
	});
	const appSecret = Secret.fromSecretCompleteArn(
		stack,
		"PreviewAppCredential",
		appCredentialArn.valueAsString
	);

	const lambdaSecurityGroup = new SecurityGroup(stack, "LambdaSecurityGroup", {
		allowAllOutbound: false,
		description: "Preview Lambda outbound access",
		vpc,
	});
	const databaseSecurityGroup = SecurityGroup.fromSecurityGroupId(
		stack,
		"SharedDatabaseSecurityGroup",
		"sg-0578d2afdbc08dbc6",
		{ mutable: false }
	);
	lambdaSecurityGroup.addEgressRule(albSecurityGroup, Port.tcp(previewPort));
	lambdaSecurityGroup.addEgressRule(databaseSecurityGroup, Port.tcp(5432));
	lambdaSecurityGroup.addEgressRule(
		Peer.anyIpv4(),
		Port.tcp(443),
		"GitHub API and CloudFormation migration response"
	);
	const albIngress = new CfnSecurityGroupIngress(
		stack,
		"PreviewAlbLambdaIngress",
		{
			description: `Preview ALB access from ${previewId} Lambda`,
			fromPort: previewPort,
			groupId: albSecurityGroup.securityGroupId,
			ipProtocol: "tcp",
			sourceSecurityGroupId: lambdaSecurityGroup.securityGroupId,
			toPort: previewPort,
		}
	);
	const databaseIngress = new CfnSecurityGroupIngress(
		stack,
		"PreviewLambdaDatabaseIngress",
		{
			description: `PostgreSQL from ${previewId} Lambda`,
			fromPort: 5432,
			groupId: databaseSecurityGroup.securityGroupId,
			ipProtocol: "tcp",
			sourceSecurityGroupId: lambdaSecurityGroup.securityGroupId,
			toPort: 5432,
		}
	);

	const permissionsBoundary = ManagedPolicy.fromManagedPolicyArn(
		stack,
		"PreviewLambdaBoundary",
		Fn.importValue("zyk-aws-admin-ci-AppBoundaryArn")
	);
	const makeRole = (id: string) =>
		new Role(stack, id, {
			assumedBy: new ServicePrincipal("lambda.amazonaws.com"),
			managedPolicies: [
				ManagedPolicy.fromAwsManagedPolicyName(
					"service-role/AWSLambdaVPCAccessExecutionRole"
				),
			],
			permissionsBoundary,
		});
	const makeLogGroup = (id: string, functionName: string) =>
		new LogGroup(stack, id, {
			logGroupName: `/aws/lambda/${functionName}`,
			removalPolicy: RemovalPolicy.DESTROY,
			retention: RetentionDays.ONE_WEEK,
		});

	const artifactDirectory = stack.node.tryGetContext(
		"previewServerArtifactsDir"
	);
	const packagesDir =
		typeof artifactDirectory === "string"
			? path.resolve(artifactDirectory)
			: path.resolve(import.meta.dirname, "../../apps/server");
	const lambdaDefaults = {
		architecture: Architecture.ARM_64,
		handler: "index.handler",
		runtime: Runtime.NODEJS_24_X,
		securityGroups: [lambdaSecurityGroup],
		vpc,
		vpcSubnets: { subnets: appSubnets },
	};
	// Deployment resolves the isolated app credentials. The functions receive no
	// permission to read either the shared app secret or the Go service secret.
	const databaseEnvironment = {
		DATABASE_URL: appSecret.secretValueFromJson("DATABASE_URL").unsafeUnwrap(),
		NODE_EXTRA_CA_CERTS: "/var/runtime/ca-cert.pem",
		NODE_OPTIONS: "--enable-source-maps",
	};
	const migrationName = `${apiName}-migrate`;
	const migrationCode = configureReleaseArtifact(
		stack,
		previewIdPattern,
		releaseTemplate,
		path.join(packagesDir, "dist-migrate"),
		"PreviewMigration"
	);
	const migration = new LambdaFunction(stack, "PreviewMigrateFunction", {
		...lambdaDefaults,
		code: migrationCode.code,
		environment: databaseEnvironment,
		functionName: migrationName,
		logGroup: makeLogGroup("PreviewMigrateLogs", migrationName),
		memorySize: 256,
		reservedConcurrentExecutions: 1,
		role: makeRole("PreviewMigrateRole"),
		timeout: Duration.minutes(2),
	});
	migration.node.addDependency(databaseIngress);
	const migrationAssetKey = migrationCode.attach(migration);

	const migrations = new CustomResource(stack, "PreviewMigrations", {
		properties: {
			MigrationAssetKey: migrationAssetKey,
			ReleaseCodeKey: migrationCode.releaseKey,
		},
		resourceType: "Custom::PrismaMigrations",
		serviceTimeout: Duration.seconds(150),
		serviceToken: migration.functionArn,
	});
	const apiCode = configureReleaseArtifact(
		stack,
		previewIdPattern,
		releaseTemplate,
		path.join(packagesDir, "dist-lambda"),
		"PreviewApi"
	);
	const api = new LambdaFunction(stack, "PreviewApiFunction", {
		...lambdaDefaults,
		code: apiCode.code,
		environment: {
			...databaseEnvironment,
			BETTER_AUTH_SECRET: appSecret
				.secretValueFromJson("BETTER_AUTH_SECRET")
				.unsafeUnwrap(),
			BETTER_AUTH_URL: previewSiteUrl.valueAsString,
			CORS_ORIGIN: previewSiteUrl.valueAsString,
			// 和生产一致：每个实例 1 个连接，空闲 60 秒由数据库断开（见 infra/api/template.yaml）
			DATABASE_IDLE_SESSION_TIMEOUT_SECONDS: "60",
			DATABASE_POOL_MAX: "1",
			GO_GATEWAY_PREVIEW_ID: previewId,
			GO_GATEWAY_URL: `http://${previewAlbDns.valueAsString}:${previewPort}`,
			NODE_ENV: "production",
		},
		functionName: apiName,
		logGroup: makeLogGroup("PreviewApiLogs", apiName),
		memorySize: 1024,
		reservedConcurrentExecutions: 2,
		role: makeRole("PreviewApiRole"),
		timeout: Duration.seconds(20),
	});
	api.node.addDependency(albIngress, migrations);
	apiCode.attach(api);
	const stageName = "preview";
	const gateway = new RestApi(stack, "PreviewRestApi", {
		cloudWatchRole: false,
		defaultIntegration: new LambdaIntegration(api, { allowTestInvoke: false }),
		defaultMethodOptions: { authorizationType: AuthorizationType.IAM },
		deployOptions: {
			stageName,
			throttlingBurstLimit: 12,
			throttlingRateLimit: 8,
		},
		endpointTypes: [EndpointType.REGIONAL],
		restApiName: apiName,
	});
	gateway.root.addMethod("GET");

	const authRoutes = gateway.root
		.addResource("api")
		.addResource("auth")
		.addProxy({ anyMethod: false });
	const trpcRoutes = gateway.root
		.addResource("trpc")
		.addProxy({ anyMethod: false });
	const frontendMethods = ["GET", "POST"] as const;
	for (const method of frontendMethods) {
		authRoutes.addMethod(method);
		trpcRoutes.addMethod(method);
	}

	const previewDomainArn = new CfnParameter(stack, "PreviewApiDomainArn", {
		allowedPattern: `^$|^arn:aws:apigateway:${stack.region}::/domainnames/api-preview[.]izyk[.]online$`,
		default: "",
		type: "String",
	});
	const hasPreviewDomain = new CfnCondition(stack, "HasPreviewApiDomain", {
		expression: Fn.conditionNot(
			Fn.conditionEquals(previewDomainArn.valueAsString, "")
		),
	});
	const domainRule = new CfnRoutingRule(stack, "PreviewDomainRule", {
		actions: [
			{
				invokeApi: {
					apiId: gateway.restApiId,
					stage: gateway.deploymentStage.stageName,
					stripBasePath: false,
				},
			},
		],
		conditions: [
			{
				matchHeaders: {
					anyOf: [{ header: "X-Preview-Id", valueGlob: previewId }],
				},
			},
		],
		domainNameArn: previewDomainArn.valueAsString,
		priority: routingPriority,
	});
	domainRule.cfnOptions.condition = hasPreviewDomain;

	// The preview Worker uses a separate signer scoped to just these routes.
	const workerSigner = new User(stack, "PreviewWorkerSigner", {
		path: "/zyk-aws-admin/preview/",
		permissionsBoundary,
	});
	workerSigner.addToPolicy(
		new PolicyStatement({
			actions: ["execute-api:Invoke"],
			resources: frontendMethods.flatMap((method) => [
				gateway.arnForExecuteApi(method, "/api/auth/*", stageName),
				gateway.arnForExecuteApi(method, "/trpc/*", stageName),
			]),
		})
	);

	const functionNameOutput = new CfnOutput(stack, "PreviewApiFunctionName", {
		value: api.functionName,
	});
	const endpoint = new CfnOutput(stack, "PreviewApiEndpoint", {
		value: gateway.url,
	});
	const restApiId = new CfnOutput(stack, "PreviewRestApiId", {
		value: gateway.restApiId,
	});
	const workerSignerName = new CfnOutput(stack, "PreviewWorkerSignerName", {
		value: workerSigner.userName,
	});
	return { endpoint, functionNameOutput, restApiId, workerSignerName };
}
