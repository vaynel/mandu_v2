#!/bin/sh
# 빈 데이터 폴더로 처음 시작할 때 한 번 실행된다.
# Mandu의 마이그레이션 계정과 앱 계정, Keycloak 계정을 서로 다른 역할과 DB로 나눈다.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_password="$MANDU_MIGRATOR_PASSWORD" \
  -v app_password="$MANDU_APP_PASSWORD" \
  -v keycloak_password="$KEYCLOAK_DB_PASSWORD" <<'SQL'
-- 마이그레이션 계정: 테이블을 소유하고 스키마를 바꾼다. 서비스 실행에는 쓰지 않는다.
create role mandu_migrator login password :'migrator_password'
  nosuperuser nocreatedb nocreaterole nobypassrls;

-- 앱 계정: API가 쓴다. 테이블을 소유하지 않고 행 보안을 우회할 수 없다.
create role mandu_app login password :'app_password'
  nosuperuser nocreatedb nocreaterole nobypassrls;

create role keycloak login password :'keycloak_password'
  nosuperuser nocreatedb nocreaterole nobypassrls;

create database mandu owner mandu_migrator;
create database keycloak owner keycloak;

revoke all on database mandu from public;
revoke all on database keycloak from public;
grant connect on database mandu to mandu_app;
SQL
