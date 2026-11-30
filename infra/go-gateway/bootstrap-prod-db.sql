\set ON_ERROR_STOP on
\getenv runtime_password_scram GO_GATEWAY_PROD_PASSWORD_SCRAM

DO $$
BEGIN
    IF current_database() <> 'postgres' THEN
        RAISE EXCEPTION 'Connect to the postgres maintenance database first';
    END IF;
END
$$;

SELECT pg_advisory_lock(7426973659048);

SELECT 'CREATE ROLE zyk_go_gateway_prod_owner NOLOGIN'
WHERE NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'zyk_go_gateway_prod_owner'
) \gexec

SELECT format(
    'CREATE ROLE zyk_go_gateway_prod_app LOGIN NOINHERIT PASSWORD %L',
    :'runtime_password_scram'
)
WHERE NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'zyk_go_gateway_prod_app'
) \gexec

DO $$
BEGIN
    IF EXISTS (
        SELECT FROM pg_roles
        WHERE rolname IN ('zyk_go_gateway_prod_owner', 'zyk_go_gateway_prod_app')
          AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
              OR (rolcanlogin <> (rolname = 'zyk_go_gateway_prod_app')))
    ) OR EXISTS (
        SELECT FROM pg_auth_members AS membership
        JOIN pg_roles AS roles ON membership.member = roles.oid
        WHERE roles.rolname = 'zyk_go_gateway_prod_app'
    ) THEN
        RAISE EXCEPTION 'Production Go roles have unexpected privileges';
    END IF;

    IF EXISTS (
        SELECT FROM pg_database
        WHERE datname = 'zyk_go_gateway_prod'
          AND pg_get_userbyid(datdba) <> 'zyk_go_gateway_prod_owner'
    ) THEN
        RAISE EXCEPTION 'An independently owned production database already exists';
    END IF;
END
$$;

SELECT format('GRANT zyk_go_gateway_prod_owner TO %I WITH SET TRUE', session_user) \gexec

SELECT 'CREATE DATABASE zyk_go_gateway_prod OWNER zyk_go_gateway_prod_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'zyk_go_gateway_prod') \gexec

SET ROLE zyk_go_gateway_prod_owner;
REVOKE ALL ON DATABASE zyk_go_gateway_prod FROM PUBLIC;
SELECT format('GRANT CONNECT ON DATABASE zyk_go_gateway_prod TO %I', session_user) \gexec
RESET ROLE;

\connect zyk_go_gateway_prod

BEGIN;
SET LOCAL ROLE zyk_go_gateway_prod_owner;
SELECT pg_advisory_xact_lock(7426973659048);

DO $$
BEGIN
    IF EXISTS (
        SELECT FROM pg_namespace
        WHERE nspname = 'go_gateway' AND pg_get_userbyid(nspowner) <> current_user
    ) OR EXISTS (
        SELECT FROM pg_class
        WHERE oid = to_regclass('go_gateway.records')
          AND (relkind <> 'r' OR pg_get_userbyid(relowner) <> current_user)
    ) THEN
        RAISE EXCEPTION 'An independently owned Go schema or table already exists';
    END IF;
END
$$;

SELECT to_regclass('go_gateway.records') IS NULL AS needs_schema \gset
\if :needs_schema
\ir ../../apps/go-gateway/migrations/001_create_records.sql
\endif

REVOKE ALL ON DATABASE zyk_go_gateway_prod FROM zyk_go_gateway_prod_app;
GRANT CONNECT ON DATABASE zyk_go_gateway_prod TO zyk_go_gateway_prod_app;
REVOKE ALL ON SCHEMA go_gateway FROM PUBLIC, zyk_go_gateway_prod_app;
GRANT USAGE ON SCHEMA go_gateway TO zyk_go_gateway_prod_app;
REVOKE ALL ON TABLE go_gateway.records FROM PUBLIC, zyk_go_gateway_prod_app;
GRANT SELECT, INSERT ON TABLE go_gateway.records TO zyk_go_gateway_prod_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA go_gateway FROM PUBLIC, zyk_go_gateway_prod_app;
GRANT USAGE ON SEQUENCE go_gateway.records_id_seq TO zyk_go_gateway_prod_app;
COMMIT;
