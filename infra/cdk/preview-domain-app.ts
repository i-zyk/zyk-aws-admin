import { App, CfnOutput, CfnParameter, Stack, Tags } from "aws-cdk-lib";
import { CfnDomainName } from "aws-cdk-lib/aws-apigateway";

const app = new App();
const stack = new Stack(app, "PreviewApiDomain", {
	env: { account: "181027096321", region: "us-east-2" },
	stackName: "zyk-aws-admin-preview-domain",
});

Tags.of(stack).add("Project", "zyk-aws-admin");
Tags.of(stack).add("Environment", "preview");

const certificateArn = new CfnParameter(stack, "CertificateArn", {
	allowedPattern: `arn:aws:acm:${stack.region}:${stack.account}:certificate/[0-9a-f-]+`,
	type: "String",
});
const domain = new CfnDomainName(stack, "PreviewDomain", {
	domainName: "api-preview.izyk.online",
	endpointConfiguration: { types: ["REGIONAL"] },
	regionalCertificateArn: certificateArn.valueAsString,
	routingMode: "ROUTING_RULE_ONLY",
	securityPolicy: "TLS_1_2",
});

export const domainArnOutput = new CfnOutput(stack, "DomainArn", {
	value: domain.attrDomainNameArn,
});
export const dnsTargetOutput = new CfnOutput(stack, "RegionalDnsTarget", {
	value: domain.attrRegionalDomainName,
});

app.synth();
