"""Look up a preview stack by PR number and verify its ownership tags."""

import boto3
from botocore.exceptions import ClientError

stacks = boto3.client("cloudformation")


def get_stack(pr):
    name = f"zyk-go-gateway-pr-{pr}"
    try:
        stack = stacks.describe_stacks(StackName=name)["Stacks"][0]
    except ClientError as error:
        detail = error.response["Error"]
        if detail["Code"] == "ValidationError" and detail["Message"].endswith("does not exist"):
            return None
        raise
    tags = {tag["Key"]: tag["Value"] for tag in stack.get("Tags", [])}
    expected = {"Project": "zyk-aws-admin", "Environment": "preview", "PreviewId": f"pr-{pr}"}
    if any(tags.get(key) != value for key, value in expected.items()):
        raise ValueError("Stack is not owned by this preview")
    return stack
