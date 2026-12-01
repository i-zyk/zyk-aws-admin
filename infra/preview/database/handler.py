"""Provision or remove the isolated application and Go databases for one preview."""

import json
import os
import secrets
import ssl
from contextlib import closing
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import boto3
from pg8000.native import Connection, identifier, literal

ROOT = Path(__file__).parent
ENDPOINT = os.environ["DATABASE_HOST"]
OPERATOR_SECRET = os.environ["DATABASE_PROVISIONER_SECRET"]
PROVISIONER_TAG = "zyk-aws-admin-preview"
manager = boto3.client("secretsmanager")
tls = ssl.create_default_context(cafile=str(ROOT / "rds-global-bundle.pem"))


def connect(user, password, database):
    return Connection(
        user=user,
        password=password,
        host=ENDPOINT,
        database=database,
        ssl_context=tls,
        timeout=8,
    )


def owned_secret(name, pr):
    try:
        description = manager.describe_secret(SecretId=name)
    except manager.exceptions.ResourceNotFoundException:
        return None
    tags = {tag["Key"]: tag["Value"] for tag in description.get("Tags", [])}
    if tags.get("ManagedBy") != PROVISIONER_TAG or tags.get("PreviewId") != f"pr-{pr}":
        raise ValueError("Database secret belongs to an independently managed environment")
    return description


def credential(name, database, role, pr, is_go):
    suffix = "&sslrootcert=/app/rds-global-bundle.pem" if is_go else ""
    password = secrets.token_urlsafe(36)
    url = (
        f"postgresql://{role}:{quote(password, safe='')}@{ENDPOINT}:5432/"
        f"{database}?sslmode=verify-full{suffix}"
    )
    value = {"DATABASE_URL": url}
    if not is_go:
        value["BETTER_AUTH_SECRET"] = secrets.token_urlsafe(48)
    try:
        manager.create_secret(
            Name=name,
            SecretString=json.dumps(value),
            Tags=[
                {"Key": "ManagedBy", "Value": PROVISIONER_TAG},
                {"Key": "PreviewId", "Value": f"pr-{pr}"},
            ],
        )
    except manager.exceptions.ResourceExistsException:
        pass
    description = owned_secret(name, pr)
    if not description or description.get("DeletedDate"):
        raise ValueError("Preview database credential is not available")
    secret = manager.get_secret_value(SecretId=description["ARN"])
    url = urlsplit(json.loads(secret["SecretString"])["DATABASE_URL"])
    if (url.hostname, url.username, url.path) != (ENDPOINT, role, f"/{database}"):
        raise ValueError("Existing database secret belongs to another preview")
    return description["ARN"], unquote(url.password)


def database_exists(admin, owner, database):
    existing = admin.run(
        """SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = :name""",
        name=database,
    )
    if existing and existing[0][0] != owner:
        raise ValueError("Database belongs to an independently managed environment")
    return bool(existing)


def ensure_database(admin, owner, database, role, password):
    role_name = identifier(role)
    database_name = identifier(database)
    if not admin.run("SELECT 1 FROM pg_roles WHERE rolname = :role", role=role):
        admin.run(f"CREATE ROLE {role_name} LOGIN PASSWORD {literal(password)}")
    if not database_exists(admin, owner, database):
        admin.run(f"CREATE DATABASE {database_name}")
    admin.run(f"REVOKE ALL ON DATABASE {database_name} FROM PUBLIC")
    admin.run(f"GRANT CONNECT ON DATABASE {database_name} TO {role_name}")


def initialize_schema(admin, database, role, is_go):
    role_name = identifier(role)
    with closing(connect(admin["username"], admin["password"], database)) as db:
        if not is_go:
            db.run(f"GRANT USAGE, CREATE ON SCHEMA public TO {role_name}")
            return
        db.run("BEGIN")
        try:
            if not db.run("SELECT to_regclass('go_gateway.records') IS NOT NULL")[0][0]:
                db.run((ROOT / "001_create_records.sql").read_text(encoding="utf-8"))
            db.run(f"GRANT USAGE ON SCHEMA go_gateway TO {role_name}")
            db.run(f"GRANT SELECT, INSERT ON go_gateway.records TO {role_name}")
            db.run(f"GRANT USAGE ON ALL SEQUENCES IN SCHEMA go_gateway TO {role_name}")
            db.run("COMMIT")
        except Exception:
            db.run("ROLLBACK")
            raise


def remove_database(admin, owner, name, database, role, pr):
    description = owned_secret(name, pr)
    if not description:
        return
    if database_exists(admin, owner, database):
        admin.run(f"DROP DATABASE {identifier(database)}")
    admin.run(f"DROP ROLE IF EXISTS {identifier(role)}")
    if not description.get("DeletedDate"):
        try:
            manager.delete_secret(SecretId=description["ARN"], ForceDeleteWithoutRecovery=True)
        except manager.exceptions.ResourceNotFoundException:
            pass


def handler(event, _context):
    pr = event.get("pr")
    if type(pr) is not int or not 1 <= pr <= 9_999_999_999:
        raise ValueError("Invalid preview PR number")
    action = event.get("action", "create")
    if action not in {"create", "delete"}:
        raise ValueError("Unknown preview database action")
    operator = json.loads(manager.get_secret_value(SecretId=OPERATOR_SECRET)["SecretString"])
    databases = (
        ("AppCredentialArn", f"zyk-aws-admin/pr-{pr}/app", f"zyk_aws_admin_pr{pr}", False),
        ("DatabaseCredentialArn", f"zyk-go-gateway/pr-{pr}/database", f"zyk_go_gateway_pr{pr}", True),
    )
    result = {}
    with closing(connect(operator["username"], operator["password"], "postgres")) as admin:
        admin.run("SELECT pg_advisory_lock(:key)", key=1_000_000_000_000 + pr)
        for parameter, name, database, is_go in databases:
            role = f"{database}_app"
            if action == "delete":
                remove_database(admin, operator["username"], name, database, role, pr)
                continue
            arn, password = credential(name, database, role, pr, is_go)
            ensure_database(admin, operator["username"], database, role, password)
            initialize_schema(operator, database, role, is_go)
            # Fail before returning credentials if the preview account cannot connect.
            with closing(connect(role, password, database)) as connection:
                connection.run("SELECT 1")
            result[parameter] = arn
    return {"status": "removed"} if action == "delete" else result
