begin;

alter table public.payroll_daily add column details jsonb not null default '{}'::jsonb;

create table public.payroll_monthly (
  company_id uuid not null,
  job_id text not null,
  month date not null check (extract(day from month) = 1),
  approved boolean not null,
  pay jsonb not null check (jsonb_typeof(pay) = 'object'),
  primary key (company_id, job_id, month),
  foreign key (company_id, job_id) references public.payroll_employees(company_id, job_id)
);
alter table public.payroll_monthly enable row level security;
revoke all on public.payroll_monthly from public, anon, authenticated;
grant select, insert, update, delete on public.payroll_monthly to authenticated;
create policy monthly_employee_read on public.payroll_monthly for select to authenticated
  using (exists (select 1 from public.payroll_employees e
    where e.company_id = payroll_monthly.company_id and e.job_id = payroll_monthly.job_id));
create policy monthly_owner_write on public.payroll_monthly for all to authenticated
  using (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())))
  with check (company_id in (select c.id from public.payroll_companies c where c.owner_id = (select auth.uid())));

-- Project administrators provision the owner company. An owner can then publish one month atomically.
create function public.publish_payroll_month(target_company uuid, target_month date, employee_rows jsonb)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  employee jsonb;
  day jsonb;
  job text;
  day_date date;
begin
  if not exists(select 1 from public.payroll_companies c where c.id = target_company and c.owner_id = auth.uid()) then
    raise exception 'Only the company owner can publish payroll';
  end if;
  if target_month is null or extract(day from target_month) <> 1 or jsonb_typeof(employee_rows) is distinct from 'array' then
    raise exception 'Select a valid payroll month';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target_company::text || '/' || target_month::text, 0));
  delete from public.payroll_daily where company_id = target_company and worked_on >= target_month
    and worked_on < target_month + interval '1 month';
  delete from public.payroll_monthly where company_id = target_company and month = target_month;
  for employee in select value from jsonb_array_elements(employee_rows) loop
    job := employee->>'job_id';
    insert into public.payroll_employees (company_id, job_id, name) values (target_company,job,employee->>'name')
      on conflict (company_id, job_id) do update set name = excluded.name;
    insert into public.payroll_monthly values (target_company,job,target_month,(employee->>'approved')::boolean,employee->'pay');
    for day in select value from jsonb_array_elements(employee->'days') loop
      day_date := (day->>'date')::date;
      if day_date is null or day_date < target_month or day_date >= target_month + interval '1 month' then
        raise exception 'Attendance date falls outside the selected month';
      end if;
      insert into public.payroll_daily (company_id,job_id,worked_on,regular_minutes,overtime_minutes,double_overtime_minutes,details)
        values (target_company,job,day_date,(day->>'regular')::integer,(day->>'ot')::integer,
          (day->>'double')::integer,day->'details');
    end loop;
  end loop;
end;
$$;

create function public.payroll_registration_identity(registration_code text)
returns table (company_id uuid, job_id text)
language sql security definer set search_path = ''
as $$
  select r.company_id, r.job_id from payroll_private.registration_codes r
    join public.payroll_employees e using (company_id, job_id)
    where registration_code ~ '^[0-9a-fA-F]{32}$'
      and r.code_hash = sha256(convert_to(lower(registration_code), 'UTF8'))
      and r.expires_at > now() and e.user_id is null;
$$;
revoke all on function public.payroll_registration_identity(text) from public, anon, authenticated;
grant execute on function public.payroll_registration_identity(text) to service_role;
revoke all on function public.publish_payroll_month(uuid,date,jsonb) from public, anon, authenticated;
grant execute on function public.publish_payroll_month(uuid,date,jsonb) to authenticated;

commit;
