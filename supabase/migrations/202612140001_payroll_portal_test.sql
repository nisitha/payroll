begin;

create schema if not exists payroll_private;
revoke all on schema payroll_private from public, anon, authenticated;

create table public.payroll_companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  owner_id uuid not null references auth.users(id)
);

create table public.payroll_employees (
  company_id uuid not null references public.payroll_companies(id),
  job_id text not null check (length(btrim(job_id)) between 1 and 1000),
  name text not null check (length(btrim(name)) between 1 and 1000),
  user_id uuid references auth.users(id),
  primary key (company_id, job_id),
  unique (company_id, user_id)
);

create table public.payroll_daily (
  company_id uuid not null,
  job_id text not null,
  worked_on date not null,
  regular_minutes integer not null check (regular_minutes >= 0),
  overtime_minutes integer not null check (overtime_minutes >= 0),
  double_overtime_minutes integer not null check (double_overtime_minutes >= 0),
  primary key (company_id, job_id, worked_on),
  foreign key (company_id, job_id) references public.payroll_employees(company_id, job_id)
);

create table payroll_private.registration_codes (
  company_id uuid not null,
  job_id text not null,
  code_hash bytea not null unique,
  expires_at timestamptz not null,
  primary key (company_id, job_id),
  foreign key (company_id, job_id) references public.payroll_employees(company_id, job_id)
);

revoke all on public.payroll_companies, public.payroll_employees, public.payroll_daily from public, anon, authenticated;
grant select on public.payroll_companies to authenticated;
grant select, insert (company_id, job_id, name), update (name) on public.payroll_employees to authenticated;
grant select, insert, update, delete on public.payroll_daily to authenticated;

alter table public.payroll_companies enable row level security;
alter table public.payroll_employees enable row level security;
alter table public.payroll_daily enable row level security;

create policy company_owner_read on public.payroll_companies for select to authenticated
  using (owner_id = (select auth.uid()));

create policy employee_read on public.payroll_employees for select to authenticated
  using (user_id = (select auth.uid()) or
    company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())));
create policy employee_owner_add on public.payroll_employees for insert to authenticated
  with check (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())));
create policy employee_owner_update on public.payroll_employees for update to authenticated
  using (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())));

create policy daily_employee_read on public.payroll_daily for select to authenticated
  using (exists (
    select 1 from public.payroll_employees e
    where e.company_id = payroll_daily.company_id and e.job_id = payroll_daily.job_id
  ));
create policy daily_owner_write on public.payroll_daily for all to authenticated
  using (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())))
  with check (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())));

create function public.issue_payroll_registration(target_company uuid, target_employee text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  new_code text := replace(gen_random_uuid()::text, '-', '');
begin
  perform 1 from public.payroll_employees e
    join public.payroll_companies c on c.id = e.company_id
    where e.company_id = target_company and e.job_id = target_employee
      and c.owner_id = (select auth.uid()) and e.user_id is null
    for update of e;
  if not found then
    raise exception 'Employee is unavailable for registration';
  end if;
  insert into payroll_private.registration_codes (company_id, job_id, code_hash, expires_at)
    values (target_company, target_employee, sha256(convert_to(new_code, 'UTF8')), now() + interval '7 days')
    on conflict (company_id, job_id) do update
      set code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  return new_code;
end;
$$;

create function public.claim_payroll_registration(registration_code text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  code_digest bytea;
  employee_company uuid;
  employee_job text;
begin
  if caller is null or registration_code is null or registration_code !~ '^[0-9a-fA-F]{32}$' then
    return false;
  end if;
  code_digest := sha256(convert_to(lower(registration_code), 'UTF8'));
  select r.company_id, r.job_id into employee_company, employee_job
    from payroll_private.registration_codes r where r.code_hash = code_digest and r.expires_at > now();
  if not found then return false; end if;

  -- Lock in the same order as issue_payroll_registration.
  perform 1 from public.payroll_employees e
    where e.company_id = employee_company and e.job_id = employee_job and e.user_id is null
    for update;
  if not found then return false; end if;
  delete from payroll_private.registration_codes r
    where r.company_id = employee_company and r.job_id = employee_job
      and r.code_hash = code_digest and r.expires_at > now();
  if not found then return false; end if;

  update public.payroll_employees set user_id = caller
    where company_id = employee_company and job_id = employee_job;
  return true;
exception when unique_violation then
  return false;
end;
$$;

revoke all on function public.issue_payroll_registration(uuid, text),
  public.claim_payroll_registration(text) from public, anon, authenticated;
grant execute on function public.issue_payroll_registration(uuid, text),
  public.claim_payroll_registration(text) to authenticated;

alter table payroll_private.registration_codes enable row level security;
revoke all on payroll_private.registration_codes from public, anon, authenticated;

commit;
