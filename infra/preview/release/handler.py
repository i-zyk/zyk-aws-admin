"""Create or update a preview using verified build artifacts."""

import hashlib
import io
import json
import os
import re
import stat
from contextlib import closing
from pathlib import PurePosixPath
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import boto3
from botocore.exceptions import ClientError

from preview_stack import get_stack, stacks

BUCKET = os.environ["ARTIFACT_BUCKET"]
PROJECT = "zyk-aws-admin-preview-build"
BUILD_ID = re.compile(r"zyk-aws-admin-preview-build:([0-9a-f-]{36})")
REVISION = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
MAX_ARTIFACT = 100 * 1024 * 1024
MAX_LAMBDA_FILES = 250 * 1024 * 1024
READY_STATES = {"CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}

s3 = boto3.client("s3")
builds = boto3.client("codebuild")
ecr = boto3.client("ecr")
functions = boto3.client("lambda")
iam = boto3.client("iam")
manager = boto3.client("secretsmanager")


def verified_build(build_id, pr, revision):
    match = BUILD_ID.fullmatch(build_id)
    if not match:
        raise ValueError("Invalid preview build ID")
    result = builds.batch_get_builds(ids=[build_id])["builds"]
    if len(result) != 1:
        raise ValueError("Preview build not found")
    build = result[0]
    key = f"builds/{match[1]}/preview.zip"
    variables = {
        item["name"]: item["value"]
        for item in build["environment"]["environmentVariables"]
    }
    source_prefix = f"{BUCKET}/source/pr-{pr}/"
    if (
        build["projectName"] != PROJECT
        or build["buildStatus"] != "SUCCEEDED"
        or build["artifacts"]["location"] != f"arn:aws:s3:::{BUCKET}/{key}"
        or build["source"]["type"] != "S3"
        or not build["source"]["location"].startswith(source_prefix)
        or variables.get("PREVIEW_PR") != str(pr)
        or variables.get("PREVIEW_REVISION") != revision
    ):
        raise ValueError("Build does not match the requested preview")
    return build, key


def read_artifact(key):
    result = s3.get_object(Bucket=BUCKET, Key=key)
    with closing(result["Body"]) as body:
        if result["ContentLength"] > MAX_ARTIFACT:
            raise ValueError("Preview build artifact is too large")
        return io.BytesIO(body.read(MAX_ARTIFACT + 1))


def verified_image(archive, pr, revision, build_number):
    member = archive.getinfo("preview-manifest.json")
    if member.file_size > 4096:
        raise ValueError("Preview manifest is too large")
    manifest = json.loads(archive.read(member))
    tag = f"pr-{pr}-{revision}-{build_number}"
    digest = manifest.get("imageDigest", "")
    if (
        manifest.get("pr") != pr
        or manifest.get("revision") != revision
        or manifest.get("imageTag") != tag
        or not DIGEST.fullmatch(digest)
    ):
        raise ValueError("Preview image manifest does not match the build")
    image = ecr.describe_images(
        repositoryName="zyk-go-gateway", imageIds=[{"imageTag": tag}]
    )["imageDetails"]
    if len(image) != 1 or image[0]["imageDigest"] != digest:
        raise ValueError("Preview image digest does not match ECR")
    return digest


def lambda_zip(archive, folder):
    prefix = f"apps/server/{folder}/"
    entries = [
        item
        for item in archive.infolist()
        if item.filename.startswith(prefix) and not item.is_dir()
    ]
    names = {item.filename for item in entries}
    if (
        len(names) != len(entries)
        or f"{prefix}index.mjs" not in names
        or sum(item.file_size for item in entries) > MAX_LAMBDA_FILES
    ):
        raise ValueError("Invalid Lambda build artifact")
    output = io.BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as package:
        for entry in sorted(entries, key=lambda item: item.filename):
            name = entry.filename.removeprefix(prefix)
            if (
                PurePosixPath(name).is_absolute()
                or ".." in PurePosixPath(name).parts
                or "\\" in name
                or stat.S_ISLNK(entry.external_attr >> 16)
            ):
                raise ValueError("Unexpected path in Lambda build artifact")
            package.writestr(
                ZipInfo(name), archive.read(entry), compress_type=ZIP_DEFLATED
            )
    return output.getvalue()


def store_lambda(pr, data):
    digest = hashlib.sha256(data).hexdigest()
    key = f"releases/pr-{pr}/{digest}.zip"
    try:
        s3.put_object(
            Bucket=BUCKET,
            Key=key,
            Body=data,
            ContentType="application/zip",
            IfNoneMatch="*",
        )
    except ClientError as error:
        # Content-addressed object already exists from a previous promotion.
        if error.response["Error"]["Code"] != "PreconditionFailed":
            raise
    return key


def create_preview(pr, stack_name, changes):
    response = functions.invoke(
        FunctionName=os.environ["DATABASE_PROVISIONER"],
        Payload=json.dumps({"pr": pr}).encode(),
    )
    with closing(response["Payload"]) as payload:
        credentials = json.load(payload)
    if response.get("FunctionError"):
        raise RuntimeError("Preview database setup failed; check the provisioner log")
    parameters = {
        "PreviewPr": str(pr),
        "PreviewListenerArn": os.environ["PREVIEW_LISTENER_ARN"],
        "PreviewAlbDns": os.environ["PREVIEW_ALB_DNS"],
        "AlbSecurityGroupId": os.environ["PREVIEW_ALB_SECURITY_GROUP_ID"],
        "PreviewApiDomainArn": os.environ["PREVIEW_API_DOMAIN_ARN"],
        "PreviewSiteUrl": f"https://pr-{pr}.preview.izyk.online",
        "RulePriority": str((pr - 1) % 50_000 + 1),
        "AppCredentialArn": credentials["AppCredentialArn"],
        "DatabaseCredentialArn": credentials["DatabaseCredentialArn"],
        **changes,
    }
    stacks.create_stack(
        StackName=stack_name,
        TemplateURL=os.environ["PREVIEW_STACK_TEMPLATE_URL"],
        RoleARN=os.environ["PREVIEW_STACK_ROLE_ARN"],
        Capabilities=["CAPABILITY_IAM"],
        OnFailure="DELETE",
        Parameters=[
            {"ParameterKey": key, "ParameterValue": value}
            for key, value in parameters.items()
        ],
        Tags=[
            {"Key": "Environment", "Value": "preview"},
            {"Key": "PreviewId", "Value": f"pr-{pr}"},
            {"Key": "Project", "Value": "zyk-aws-admin"},
        ],
    )


def worker_secret(pr, stack):
    if stack is None or stack["StackStatus"] not in READY_STATES:
        raise ValueError("Preview stack is not ready")
    if not any(item["ParameterKey"] == "PreviewPr" for item in stack["Parameters"]):
        return {"status": "externally-managed"}
    signer = next(
        item["OutputValue"] for item in stack["Outputs"]
        if item["OutputKey"] == "PreviewWorkerSignerName"
    )
    if not signer.startswith(f"zyk-go-gateway-pr-{pr}-PreviewWorkerSigner"):
        raise ValueError("Stack signer does not belong to this preview")
    name = f"zyk-aws-admin/pr-{pr}/worker"
    try:
        found = manager.describe_secret(SecretId=name)
    except manager.exceptions.ResourceNotFoundException:
        key = iam.create_access_key(UserName=signer)["AccessKey"]
        try:
            found = manager.create_secret(
                Name=name,
                SecretString=json.dumps(
                    {
                        "AWS_ACCESS_KEY_ID": key["AccessKeyId"],
                        "AWS_SECRET_ACCESS_KEY": key["SecretAccessKey"],
                    }
                ),
                Tags=[
                    {"Key": "ManagedBy", "Value": "zyk-aws-admin-preview"},
                    {"Key": "PreviewId", "Value": f"pr-{pr}"},
                    {"Key": "Signer", "Value": signer},
                ],
            )
        except manager.exceptions.ResourceExistsException:
            iam.delete_access_key(UserName=signer, AccessKeyId=key["AccessKeyId"])
            found = manager.describe_secret(SecretId=name)
        except ClientError:
            iam.delete_access_key(UserName=signer, AccessKeyId=key["AccessKeyId"])
            raise
        else:
            return {"status": "ready", "secretArn": found["ARN"]}
    tags = {tag["Key"]: tag["Value"] for tag in found.get("Tags", [])}
    if tags.get("Signer") != signer or tags.get("PreviewId") != f"pr-{pr}":
        raise ValueError("Worker secret does not belong to this preview")
    return {"status": "ready", "secretArn": found["ARN"]}


def handler(event, _context):
    pr = event.get("pr")
    revision = event.get("revision")
    build_id = event.get("buildId")
    if (
        type(pr) is not int
        or not 1 <= pr <= 9_999_999_999
        or not isinstance(revision, str)
        or not REVISION.fullmatch(revision)
        or not isinstance(build_id, str)
    ):
        raise ValueError("Invalid preview release request")
    build, artifact_key = verified_build(build_id, pr, revision)
    stack = get_stack(pr)
    action = event.get("action", "release")
    if action == "worker-secret":
        return worker_secret(pr, stack)
    if action != "release":
        raise ValueError("Unknown preview release action")
    with ZipFile(read_artifact(artifact_key)) as archive:
        changes = {
            "ImageDigest": verified_image(archive, pr, revision, build["buildNumber"]),
            "PreviewApiReleaseCodeKey": store_lambda(pr, lambda_zip(archive, "dist-lambda")),
            "PreviewMigrationReleaseCodeKey": store_lambda(pr, lambda_zip(archive, "dist-migrate")),
        }
    stack_name = f"zyk-go-gateway-pr-{pr}"
    if stack is None:
        if "DATABASE_PROVISIONER" not in os.environ:
            return {"status": "not-provisioned"}
        create_preview(pr, stack_name, changes)
        state = "creating"
    else:
        current = {item["ParameterKey"]: item["ParameterValue"] for item in stack["Parameters"]}
        if not changes.keys() <= current.keys():
            raise ValueError("Preview stack does not support build promotion")
        matches = all(current[key] == value for key, value in changes.items())
        status = stack["StackStatus"]
        if status == "CREATE_IN_PROGRESS" and matches:
            state = "creating"
        elif status in {"UPDATE_IN_PROGRESS", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS"} and matches:
            state = "updating"
        elif status not in READY_STATES:
            raise ValueError("Preview stack is currently changing")
        elif matches:
            state = "unchanged"
        else:
            stacks.update_stack(
                StackName=stack["StackId"],
                UsePreviousTemplate=True,
                Capabilities=["CAPABILITY_IAM"],
                Parameters=[
                    {"ParameterKey": key, "ParameterValue": changes[key]}
                    if key in changes
                    else {"ParameterKey": key, "UsePreviousValue": True}
                    for key in current
                ],
            )
            state = "updating"
    return {
        "status": state,
        "stackName": stack_name,
        "artifactKey": artifact_key,
        "imageDigest": changes["ImageDigest"],
    }
