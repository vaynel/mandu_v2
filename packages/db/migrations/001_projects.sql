-- 001. 계정, 프로젝트, 구성원과 행 보안
--
-- 실행 주체: mandu_migrator (테이블 소유자). API는 mandu_app으로만 접속한다.
-- mandu_app은 테이블을 소유하지 않고 행 보안을 우회할 수 없으므로 아래 정책이 항상 적용된다.
-- API는 요청마다 새 트랜잭션에서 검증한 사용자와 프로젝트를 mandu.user_id, mandu.project_id에 적용한다.
-- 값이 없으면 어떤 정책도 통과하지 못해 아무 행도 보이지 않는다.

create schema mandu;
create schema mandu_private;
revoke all on schema mandu, mandu_private from public;
-- 이 계정이 앞으로 만드는 함수는 권한을 따로 주기 전에는 아무도 실행할 수 없게 한다.
-- (스키마를 지정한 기본 권한으로는 PUBLIC의 기본 실행 권한을 거둘 수 없어 전체에 적용한다.)
alter default privileges revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- 테이블
-- ---------------------------------------------------------------------------

-- 로그인 계정. 발급자(issuer)와 계정 식별자(subject) 조합이 한 사람이다.
create table mandu.users (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  issuer text not null check (length(issuer) between 1 and 512),
  subject text not null check (length(subject) between 1 and 255),
  display_name text not null check (length(display_name) between 1 and 200),
  email text check (email is null or length(email) between 3 and 320),
  -- 아래 두 권한은 설치 운영자만 지정한다. 로그인으로는 생기지 않는다.
  is_install_admin boolean not null default false,
  can_create_projects boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  -- 값이 있으면 정지된 계정이다. 로그인과 기존 세션 모두 즉시 거절한다.
  disabled_at timestamptz,
  unique (issuer, subject)
);

create table mandu.projects (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  name text not null check (length(btrim(name)) between 1 and 120),
  time_zone text not null check (length(time_zone) between 1 and 64),
  owner_id bigint not null,
  -- 구성원 제외, 탈퇴, 권한 축소 때마다 올린다. 이전 버전에 묶인 연결과 실행권을 끊는 기준이다.
  access_version bigint not null default 1 check (access_version >= 1),
  version bigint not null default 1 check (version >= 1),
  created_at timestamptz not null default now()
);

-- 프로젝트와 사용자마다 한 행. 제외해도 행을 지우지 않고 state만 바꿔 이력을 남긴다.
create table mandu.memberships (
  project_id bigint not null references mandu.projects (id) on delete restrict,
  user_id bigint not null references mandu.users (id) on delete restrict,
  role text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  state text not null default 'active' check (state in ('active', 'removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

-- 사용자가 참여한 프로젝트 조회와 외래 키 확인에 쓴다.
create index memberships_user_id_idx on mandu.memberships (user_id, project_id);
-- 소유자는 프로젝트마다 한 명.
create unique index memberships_one_owner_idx on mandu.memberships (project_id) where role = 'owner' and state = 'active';

-- 소유자는 그 프로젝트의 구성원이어야 한다. 프로젝트와 첫 구성원을 한 트랜잭션에서 함께 넣는다.
alter table mandu.projects
  add constraint projects_owner_is_member_fkey
  foreign key (id, owner_id) references mandu.memberships (project_id, user_id)
  deferrable initially deferred;
create index projects_owner_id_idx on mandu.projects (owner_id);

-- ---------------------------------------------------------------------------
-- 요청 범위
-- ---------------------------------------------------------------------------

create function mandu.current_user_id() returns bigint
language sql stable
set search_path = ''
as $$ select nullif(current_setting('mandu.user_id', true), '')::bigint $$;

create function mandu.current_project_id() returns bigint
language sql stable
set search_path = ''
as $$ select nullif(current_setting('mandu.project_id', true), '')::bigint $$;

-- 현재 사용자가 그 프로젝트의 활성 구성원인지 확인한다.
-- 구성원 정책이 구성원 테이블을 다시 조회하면 정책이 자기 자신을 부르게 되므로,
-- 테이블 소유자 권한으로 실행해 그 순환을 끊는다. 판단 기준은 항상 현재 요청의 사용자다.
create function mandu_private.is_active_member(p_project_id bigint) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from mandu.memberships m
    where m.project_id = p_project_id
      and m.user_id = mandu.current_user_id()
      and m.state = 'active'
  )
$$;

-- 로그인한 계정을 등록하거나 표시 정보를 갱신한다.
-- 설치 관리 권한과 프로젝트 생성 권한은 건드리지 않으므로 로그인만으로는 권한이 생기지 않는다.
-- 정지된 계정이면 아무것도 바꾸지 않고 빈 결과를 돌려준다.
create function mandu.sign_in(p_issuer text, p_subject text, p_display_name text, p_email text)
returns table (id bigint, public_id uuid, display_name text, is_install_admin boolean, can_create_projects boolean)
language sql volatile security definer
set search_path = ''
as $$
  insert into mandu.users as u (issuer, subject, display_name, email, last_login_at)
  values (p_issuer, p_subject, p_display_name, p_email, now())
  on conflict (issuer, subject) do update
    set display_name = excluded.display_name,
        email = excluded.email,
        last_login_at = excluded.last_login_at
    where u.disabled_at is null
  returning u.id, u.public_id, u.display_name, u.is_install_admin, u.can_create_projects
$$;

-- ---------------------------------------------------------------------------
-- 행 보안
-- ---------------------------------------------------------------------------

alter table mandu.users enable row level security;
alter table mandu.projects enable row level security;
alter table mandu.memberships enable row level security;

-- 자기 계정은 항상 보인다.
create policy users_select_self on mandu.users
  for select to mandu_app
  using (id = (select mandu.current_user_id()));

-- 다른 계정은 현재 프로젝트 범위 안에서, 그 프로젝트의 활성 구성원끼리만 보인다.
create policy users_select_project_members on mandu.users
  for select to mandu_app
  using (
    (select mandu_private.is_active_member((select mandu.current_project_id())))
    and exists (
      select 1
      from mandu.memberships m
      where m.user_id = users.id
        and m.project_id = (select mandu.current_project_id())
        and m.state = 'active'
    )
  );

-- 자기 구성원 정보는 어느 프로젝트 것이든 보인다. (참여 프로젝트 목록)
create policy memberships_select_own on mandu.memberships
  for select to mandu_app
  using (user_id = (select mandu.current_user_id()));

-- 다른 구성원은 현재 프로젝트 범위 안에서 활성 구성원끼리만 보인다.
create policy memberships_select_project on mandu.memberships
  for select to mandu_app
  using (
    project_id = (select mandu.current_project_id())
    and state = 'active'
    and (select mandu_private.is_active_member((select mandu.current_project_id())))
  );

-- 프로젝트는 활성 구성원에게만 보인다. 안쪽 조회에도 구성원 정책이 적용된다.
create policy projects_select_member on mandu.projects
  for select to mandu_app
  using (
    exists (
      select 1
      from mandu.memberships m
      where m.project_id = projects.id
        and m.user_id = (select mandu.current_user_id())
        and m.state = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- 앱 계정 권한: 조회만 허용한다. 쓰기는 기능을 구현하는 마이그레이션에서 정책과 함께 연다.
-- ---------------------------------------------------------------------------

grant usage on schema mandu, mandu_private to mandu_app;
grant select on mandu.users, mandu.projects, mandu.memberships to mandu_app;
grant execute on function
  mandu.current_user_id(),
  mandu.current_project_id(),
  mandu_private.is_active_member(bigint),
  mandu.sign_in(text, text, text, text)
to mandu_app;
