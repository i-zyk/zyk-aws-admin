"""Initialize the isolated production Go database through the existing RDS SSH tunnel."""

import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import parse_qs, quote, unquote, urlsplit

ACCOUNT = "181027096321"
REGION = "us-east-2"
BASE_STACK = "zyk-aws-admin-base"
SECRET = "zyk-go-gateway/prod/database"
DATABASE = "zyk_go_gateway_prod"
RUNTIME_USER = "zyk_go_gateway_prod_app"
DIRECTORY = Path(__file__).resolve().parent
CA = DIRECTORY.parents[1] / "apps/go-gateway/certs/rds-global-bundle.pem"
TAGS = {"Project": "zyk-aws-admin", "Environment": "prod"}


def aws(profile, *args, absent=None):
    result = subprocess.run(
        ["aws", "--profile", profile, "--region", REGION, "--no-cli-pager",
         *args, "--output", "json"],
        capture_output=True, text=True,
    )
    if result.returncode:
        if absent and absent in result.stderr:
            return None
        raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout)


def run_psql(host, port, database, user, password, *args, verifier=None):
    dsn = (f"host={host} hostaddr=127.0.0.1 port={port} dbname={database} user={user} "
           "sslmode=verify-full connect_timeout=8")
    env = {**os.environ, "PGPASSWORD": password, "PGSSLROOTCERT": str(CA)}
    if verifier:
        env["GO_GATEWAY_PROD_PASSWORD_SCRAM"] = verifier
    return subprocess.check_output(
        ["psql", "-X", "-w", "-Atq", "-v", "ON_ERROR_STOP=1", dsn, *args],
        env=env, text=True,
    ).strip()


def scram_verifier(password):
    salt = secrets.token_bytes(16)
    salted = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 4096)
    stored = hashlib.sha256(hmac.digest(salted, b"Client Key", "sha256")).digest()
    server = hmac.digest(salted, b"Server Key", "sha256")
    encoded = [base64.b64encode(part).decode() for part in (salt, stored, server)]
    return f"SCRAM-SHA-256$4096:{encoded[0]}${encoded[1]}:{encoded[2]}"


def production_credential(profile, host, old_roles_exist):
    description = aws(profile, "secretsmanager", "describe-secret", "--secret-id", SECRET,
                      absent="ResourceNotFoundException")
    if description is None:
        if old_roles_exist:
            raise ValueError("Production roles exist without a matching secret")
        password = quote(secrets.token_urlsafe(36), safe="")
        url = (f"postgresql://{RUNTIME_USER}:{password}@{host}:5432/{DATABASE}"
               "?sslmode=verify-full&sslrootcert=/app/rds-global-bundle.pem")
        with tempfile.TemporaryDirectory(prefix="zyk-prod-db-") as temp:
            payload = Path(temp) / "database.json"
            payload.write_text(json.dumps({"DATABASE_URL": url}), encoding="utf-8")
            aws(profile, "secretsmanager", "create-secret", "--name", SECRET,
                "--secret-string", f"file://{payload}", "--tags",
                *[f"Key={key},Value={value}" for key, value in TAGS.items()],
                absent="ResourceExistsException")
        description = aws(profile, "secretsmanager", "describe-secret", "--secret-id", SECRET)
    tags = {item["Key"]: item["Value"] for item in description.get("Tags", [])}
    if description.get("DeletedDate") or any(tags.get(key) != value for key, value in TAGS.items()):
        raise ValueError("Production database secret has unexpected ownership or state")
    arn = description["ARN"]
    secret = aws(profile, "secretsmanager", "get-secret-value", "--secret-id", arn)
    url = urlsplit(json.loads(secret["SecretString"])["DATABASE_URL"])
    expected_query = {"sslmode": ["verify-full"], "sslrootcert": ["/app/rds-global-bundle.pem"]}
    if ((url.scheme, url.hostname, url.port, url.username, url.path) !=
            ("postgresql", host, 5432, RUNTIME_USER, f"/{DATABASE}")
            or not url.password or parse_qs(url.query) != expected_query):
        raise ValueError("Secret does not point to the isolated production Go database")
    return arn, unquote(url.password)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="zyk-iam")
    parser.add_argument("--tunnel-port", type=int, default=15432)
    args = parser.parse_args()
    if aws(args.profile, "sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("AWS profile is not in the project account")
    stack = aws(args.profile, "cloudformation", "describe-stacks", "--stack-name", BASE_STACK)
    outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Stacks"][0]["Outputs"]}
    host = outputs["DbEndpoint"]
    value = aws(args.profile, "secretsmanager", "get-secret-value", "--secret-id", outputs["DbMasterSecretArn"])
    admin = json.loads(value["SecretString"])
    maintenance = (host, args.tunnel_port, "postgres", admin["username"], admin["password"])
    old_roles = run_psql(*maintenance, "-c",
                         "SELECT EXISTS (SELECT FROM pg_roles WHERE rolname IN "
                         "('zyk_go_gateway_prod_owner', 'zyk_go_gateway_prod_app'));")
    arn, password = production_credential(args.profile, host, old_roles == "t")
    run_psql(*maintenance, "-f", str(DIRECTORY / "bootstrap-prod-db.sql"),
             verifier=scram_verifier(password))
    run_psql(host, args.tunnel_port, DATABASE, RUNTIME_USER, password,
             "-c", "SELECT id, name, created_at FROM go_gateway.records LIMIT 0;")
    print(json.dumps({"DatabaseCredentialArn": arn, "Database": DATABASE}))


if __name__ == "__main__":
    main()
