"""Delete the resources of one automatically provisioned preview."""

import json
import os
from contextlib import closing

import boto3
from botocore.exceptions import ClientError

from preview_stack import get_stack, stacks

functions = boto3.client("lambda")
iam = boto3.client("iam")
manager = boto3.client("secretsmanager")
ec2 = boto3.client("ec2")


def managed_secret(name, pr):
    try:
        secret = manager.describe_secret(SecretId=name)
    except manager.exceptions.ResourceNotFoundException:
        return None
    tags = {tag["Key"]: tag["Value"] for tag in secret.get("Tags", [])}
    if tags.get("ManagedBy") != "zyk-aws-admin-preview" or tags.get("PreviewId") != f"pr-{pr}":
        raise ValueError("Secret belongs to an independently managed preview")
    return secret


def remove_signer_keys(signer, pr, secret):
    if not signer.startswith(f"zyk-go-gateway-pr-{pr}-PreviewWorkerSigner"):
        raise ValueError("Stack signer does not belong to this preview")
    if secret and not any(tag["Key"] == "Signer" and tag["Value"] == signer for tag in secret["Tags"]):
        raise ValueError("Worker credential is not owned by the stack signer")
    try:
        keys = iam.list_access_keys(UserName=signer)["AccessKeyMetadata"]
        for key in keys:
            iam.delete_access_key(UserName=signer, AccessKeyId=key["AccessKeyId"])
    except iam.exceptions.NoSuchEntityException:
        # A previous attempt already removed a key or the IAM user.
        pass


def cleanup_databases(pr):
    response = functions.invoke(
        FunctionName=os.environ["DATABASE_PROVISIONER"],
        Payload=json.dumps({"action": "delete", "pr": pr}).encode(),
    )
    with closing(response["Payload"]) as payload:
        result = json.load(payload)
    if response.get("FunctionError") or result.get("status") != "removed":
        raise RuntimeError("Database cleanup failed; check the database provisioner log")


def detach_migration_network(pr):
    # The API and migration functions share VPC interfaces. Release the
    # migration function's references while CloudFormation deletes the API.
    # Its custom resource Delete event only sends a CloudFormation response.
    try:
        functions.update_function_configuration(
            FunctionName=f"zyk-aws-admin-api-pr-{pr}-migrate",
            VpcConfig={"SubnetIds": [], "SecurityGroupIds": []},
        )
    except functions.exceptions.ResourceNotFoundException:
        pass


def delete_orphaned_interfaces(pr, stack_id):
    summaries = stacks.get_paginator("list_stack_resources").paginate(StackName=stack_id)
    group = next(
        (resource["PhysicalResourceId"] for page in summaries
         for resource in page["StackResourceSummaries"]
         if resource["LogicalResourceId"] == "LambdaSecurityGroup0BD9FC99"
         and resource["ResourceType"] == "AWS::EC2::SecurityGroup"
         and resource["ResourceStatus"] in {"DELETE_IN_PROGRESS", "DELETE_FAILED"}),
        None,
    )
    if not group:
        return 0
    description = f"AWS Lambda VPC ENI-zyk-aws-admin-api-pr-{pr}"
    interfaces = ec2.get_paginator("describe_network_interfaces").paginate(
        Filters=[{"Name": "group-id", "Values": [group]}]
    )
    removed = 0
    for page in interfaces:
        for interface in page["NetworkInterfaces"]:
            if (
                interface["InterfaceType"] != "interface"
                or interface["Status"] != "available"
                or interface.get("RequesterManaged") is not False
                or interface.get("Attachment")
                or [item["GroupId"] for item in interface["Groups"]] != [group]
                or interface["Description"] not in {description, f"{description}-migrate"}
            ):
                continue
            try:
                ec2.delete_network_interface(NetworkInterfaceId=interface["NetworkInterfaceId"])
            except ClientError as error:
                if error.response["Error"]["Code"] != "InvalidNetworkInterfaceID.NotFound":
                    raise
            removed += 1
    return removed


def poll_deletion(pr, stack, stack_id):
    if not stack:
        return {"status": "absent"}
    if stack["StackId"] != stack_id:
        raise ValueError("Preview stack changed during deletion")
    state = stack["StackStatus"]
    if state not in {"DELETE_IN_PROGRESS", "DELETE_FAILED"}:
        raise ValueError("Preview stack is not being deleted")
    removed = delete_orphaned_interfaces(pr, stack_id)
    if state == "DELETE_FAILED":
        if not removed:
            raise ValueError("CloudFormation deletion failed; check stack events")
        stacks.delete_stack(StackName=stack_id)
    return {"status": "deleting", "interfacesRemoved": removed}


def handler(event, _context):
    pr = event.get("pr")
    action = event.get("action")
    if type(pr) is not int or not 1 <= pr <= 9_999_999_999:
        raise ValueError("Invalid preview PR number")
    if action not in {"inspect", "start", "poll", "finish"}:
        raise ValueError("Unknown preview cleanup action")
    stack = get_stack(pr)
    if stack and not any(
        item["ParameterKey"] == "PreviewPr" and item["ParameterValue"] == str(pr)
        for item in stack["Parameters"]
    ):
        return {"status": "externally-managed"}

    worker = managed_secret(f"zyk-aws-admin/pr-{pr}/worker", pr)
    if action == "inspect":
        return {"status": "managed", "removeWorker": bool(worker)}

    if action == "poll":
        return poll_deletion(pr, stack, event.get("stackId"))

    if action == "start":
        if not stack:
            return {"status": "absent"}
        state = stack["StackStatus"]
        if state == "DELETE_IN_PROGRESS":
            detach_migration_network(pr)
            return {"status": "deleting", "stackId": stack["StackId"]}
        if state.endswith("_IN_PROGRESS") or state == "REVIEW_IN_PROGRESS":
            return {"status": "busy"}
        signer = next(
            (item["OutputValue"] for item in stack.get("Outputs", [])
             if item["OutputKey"] == "PreviewWorkerSignerName"),
            None,
        )
        if signer:
            remove_signer_keys(signer, pr, worker)
        elif worker:
            raise ValueError("Worker credential exists but CloudFormation has no signer output")
        stacks.delete_stack(StackName=stack["StackId"])
        detach_migration_network(pr)
        return {"status": "deleting", "stackId": stack["StackId"]}

    if stack:
        raise ValueError("CloudFormation stack must be deleted before removing its databases")
    cleanup_databases(pr)
    if worker and not worker.get("DeletedDate"):
        try:
            manager.delete_secret(SecretId=worker["ARN"], ForceDeleteWithoutRecovery=True)
        except manager.exceptions.ResourceNotFoundException:
            pass
    return {"status": "removed"}
