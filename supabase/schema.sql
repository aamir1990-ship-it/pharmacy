-- شغّل هذا الملف مرة واحدة من Supabase > SQL Editor

create extension if not exists pgcrypto;

create table if not exists public.medicines (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sci text not null default '',
  company text not null,
  kind text not null default '',
  qty integer not null check (qty >= 0),
  expiry date not null,
  created_at timestamptz not null default now()
);

create table if not exists public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  med_id uuid not null references public.medicines(id) on delete cascade,
  qty integer not null check (qty > 0),
  user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- الدالة الوحيدة التي يحق للزائر استخدامها للسحب. تتحقق من الرصيد والصلاحية داخل قفل
-- لمنع سحب أكثر من المتوفر إذا سحب شخصان في الوقت نفسه.
create or replace function public.withdraw(p_med uuid, p_qty integer)
returns void language plpgsql security definer set search_path = public as $$
declare
  m record;
  bal integer;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  if p_qty is null or p_qty < 1 then
    raise exception 'invalid_qty';
  end if;
  select * into m from public.medicines where id = p_med for update;
  if not found then
    raise exception 'not_found';
  end if;
  if m.expiry < current_date then
    raise exception 'expired';
  end if;
  select m.qty - coalesce(sum(w.qty), 0) into bal
    from public.withdrawals w where w.med_id = p_med;
  if p_qty > bal then
    raise exception 'insufficient';
  end if;
  insert into public.withdrawals (med_id, qty, user_id) values (p_med, p_qty, auth.uid());
end;
$$;

grant execute on function public.withdraw(uuid, integer) to anon, authenticated;

-- الأمان على مستوى الصفوف
alter table public.medicines enable row level security;
alter table public.withdrawals enable row level security;
alter table public.admins enable row level security;

-- الجميع يقرأ الأدوية والسحوبات
create policy "read medicines" on public.medicines for select using (true);
-- الزائر يرى سحوباته فقط، والمشرف يرى كل السحوبات
create policy "own or admin withdrawals read" on public.withdrawals for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- المشرف فقط يضيف الأدوية ويعدلها ويحذفها ويحذف السحوبات
create policy "admin medicines" on public.medicines for all
  using (public.is_admin()) with check (public.is_admin());
create policy "admin withdrawals" on public.withdrawals for all
  using (public.is_admin()) with check (public.is_admin());

-- كل مستخدم يرى سطره فقط في جدول المشرفين
create policy "self admin row" on public.admins for select
  using (user_id = auth.uid());

-- تحديث الواجهة لحظياً عند تغيّر البيانات
alter publication supabase_realtime add table public.medicines;
alter publication supabase_realtime add table public.withdrawals;

-- يحذف الزائر حسابه نفسه (المشرف لا يحذف حسابه من الموقع)
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;
  if public.is_admin() then
    raise exception 'admin_cannot_delete';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- بيانات الزائر (موقع العمل) وتُنشأ تلقائياً عند إنشاء الحساب
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  workplace text check (workplace in ('lobby','dispensing','other')),
  workplace_other text check (char_length(workplace_other) <= 80),
  created_at timestamptz not null default now()
);

-- رسائل الزوار إلى المشرف
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  w text := new.raw_user_meta_data->>'workplace';
  wo text;
begin
  if w not in ('lobby','dispensing','other') then w := null; end if;
  wo := case when w = 'other' then left(nullif(trim(new.raw_user_meta_data->>'workplace_other'), ''), 80) else null end;
  insert into public.profiles (user_id, email, workplace, workplace_other)
  values (new.id, coalesce(new.email, ''), w, wo)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.messages enable row level security;
grant select, insert, update on public.messages to authenticated;
grant select on public.profiles to authenticated;
grant update (workplace, workplace_other) on public.profiles to authenticated;

create policy "own profile read" on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "own profile update" on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own messages insert" on public.messages for insert to authenticated
  with check (user_id = auth.uid());
create policy "own or admin messages read" on public.messages for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "admin messages update" on public.messages for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- إدارة المشرفين (للمشرف فقط)
create or replace function public.list_admins()
returns table (user_id uuid, email text)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return query
    select a.user_id, coalesce(u.email, '')::text
    from public.admins a join auth.users u on u.id = a.user_id
    order by u.email;
end;
$$;

create or replace function public.add_admin(p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  select u.id into uid from auth.users u where lower(u.email) = lower(trim(p_email));
  if uid is null then raise exception 'user_not_found'; end if;
  insert into public.admins (user_id) values (uid) on conflict (user_id) do nothing;
end;
$$;

create or replace function public.remove_admin(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  delete from public.admins where user_id = p_user;
end;
$$;

revoke execute on function public.list_admins() from public, anon;
revoke execute on function public.add_admin(text) from public, anon;
revoke execute on function public.remove_admin(uuid) from public, anon;
grant execute on function public.list_admins() to authenticated;
grant execute on function public.add_admin(text) to authenticated;
grant execute on function public.remove_admin(uuid) to authenticated;

-- حساب المشرف الرئيسي محمي: لا يُزال من الإدارة ولا يُحذف من الموقع
create or replace function public.remove_admin(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  target_email text;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if p_user = auth.uid() then raise exception 'cannot_remove_self'; end if;
  select lower(u.email) into target_email from auth.users u where u.id = p_user;
  if target_email = 'amir.mansoor22@gmail.com' then raise exception 'protected_admin'; end if;
  delete from public.admins where user_id = p_user;
end;
$$;

-- إخفاء حساب المشرف الرئيسي عن بقية المشرفين
create or replace function public.is_main_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users where id = auth.uid() and lower(email) = 'amir.mansoor22@gmail.com');
$$;

create or replace function public.hidden_from_admins(p_uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not public.is_main_admin()
     and exists (select 1 from auth.users where id = p_uid and lower(email) = 'amir.mansoor22@gmail.com');
$$;

drop policy if exists "own profile read" on public.profiles;
create policy "own profile read" on public.profiles for select to authenticated
  using (user_id = auth.uid() or (public.is_admin() and not public.hidden_from_admins(user_id)));

drop policy if exists "own or admin messages read" on public.messages;
create policy "own or admin messages read" on public.messages for select to authenticated
  using (user_id = auth.uid() or (public.is_admin() and not public.hidden_from_admins(user_id)));

create or replace function public.list_admins()
returns table (user_id uuid, email text)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return query
    select a.user_id, coalesce(u.email, '')::text
    from public.admins a join auth.users u on u.id = a.user_id
    where not public.hidden_from_admins(a.user_id)
    order by u.email;
end;
$$;

-- رسائل الزوار: المشرف الرئيسي فقط يقرأ ويرد ويحذف
alter table public.messages add column if not exists reply text check (char_length(reply) <= 2000);
alter table public.messages add column if not exists reply_at timestamptz;
grant delete on public.messages to authenticated;

drop policy if exists "own or admin messages read" on public.messages;
create policy "own or main admin messages read" on public.messages for select to authenticated
  using (user_id = auth.uid() or public.is_main_admin());

drop policy if exists "admin messages update" on public.messages;
create policy "main admin messages update" on public.messages for update to authenticated
  using (public.is_main_admin()) with check (public.is_main_admin());

create policy "main admin messages delete" on public.messages for delete to authenticated
  using (public.is_main_admin());

-- يحذف المشرف الرئيسي حساب زائر (لا يحذف مشرفاً ولا نفسه)
create or replace function public.admin_delete_visitor(target uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_main_admin() then
    raise exception 'not_main_admin';
  end if;
  if exists (select 1 from public.admins where user_id = target) then
    raise exception 'cannot_delete_admin';
  end if;
  if exists (select 1 from auth.users where id = target and lower(email) = 'amir.mansoor22@gmail.com') then
    raise exception 'protected_admin';
  end if;
  delete from public.profiles where user_id = target;
  delete from auth.users where id = target;
end;
$$;

revoke execute on function public.admin_delete_visitor(uuid) from public, anon;
grant execute on function public.admin_delete_visitor(uuid) to authenticated;

-- بيانات إلزامية للزائر: الاسم الكامل والعنوان الوظيفي
alter table public.profiles
  add column if not exists full_name text check (char_length(full_name) <= 80),
  add column if not exists job_title text check (char_length(job_title) <= 80);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  w text := new.raw_user_meta_data->>'workplace';
  wo text;
begin
  if w not in ('lobby','dispensing','other') then w := null; end if;
  wo := case when w = 'other' then left(nullif(trim(new.raw_user_meta_data->>'workplace_other'), ''), 80) else null end;
  insert into public.profiles (user_id, email, workplace, workplace_other, full_name, job_title)
  values (
    new.id, coalesce(new.email, ''), w, wo,
    left(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 80),
    left(nullif(trim(new.raw_user_meta_data->>'job_title'), ''), 80)
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

grant update (workplace, workplace_other, full_name, job_title) on public.profiles to authenticated;

-- إشعارات المخزون: كل زيادة في كمية دواء تُسجَّل هنا
create table if not exists public.stock_log (
  id uuid primary key default gen_random_uuid(),
  med_id uuid references public.medicines(id) on delete set null,
  med_name text not null,
  added integer not null check (added > 0),
  created_at timestamptz not null default now()
);
alter table public.stock_log enable row level security;
grant select on public.stock_log to authenticated;
create policy "members read stock log" on public.stock_log for select to authenticated using (true);

create or replace function public.log_stock_addition()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  diff integer;
begin
  if tg_op = 'INSERT' then diff := new.qty; else diff := new.qty - old.qty; end if;
  if diff > 0 then
    insert into public.stock_log (med_id, med_name, added) values (new.id, new.name, diff);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_stock_log on public.medicines;
create trigger trg_stock_log after insert or update of qty on public.medicines
  for each row execute function public.log_stock_addition();

-- آخر وقت اطّلع فيه الزائر على الإشعارات (يُضبط عند إنشاء الحساب، فلا تظهر له الإضافات القديمة)
alter table public.profiles add column if not exists notif_seen_at timestamptz not null default now();
grant update (notif_seen_at) on public.profiles to authenticated;

-- مجموع المسحوب لكل دواء دون كشف من سحب (يقرأه الأعضاء لحساب الرصيد)
create or replace function public.medicine_taken()
returns table (med_id uuid, taken bigint)
language sql stable security definer set search_path = public as $$
  select w.med_id, sum(w.qty)::bigint from public.withdrawals w group by w.med_id;
$$;
revoke execute on function public.medicine_taken() from public, anon;
grant execute on function public.medicine_taken() to authenticated;

-- بيانات الزوار وحركاتهم: المشرف الرئيسي فقط
drop policy if exists "own profile read" on public.profiles;
drop policy if exists "own or main admin profile read" on public.profiles;
create policy "own or main admin profile read" on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_main_admin());

drop policy if exists "own or admin withdrawals read" on public.withdrawals;
drop policy if exists "own or main admin withdrawals read" on public.withdrawals;
drop policy if exists "admin withdrawals" on public.withdrawals;
create policy "own or main admin withdrawals read" on public.withdrawals for select to authenticated
  using (user_id = auth.uid() or public.is_main_admin());
create policy "admin withdrawals insert" on public.withdrawals for insert to authenticated
  with check (public.is_admin());
create policy "admin withdrawals update" on public.withdrawals for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "admin withdrawals delete" on public.withdrawals for delete to authenticated
  using (public.is_admin());

-- حركة الأدوية لبقية المشرفين: بدون هوية الزوار إلا سحوبات المشرف نفسه
create or replace function public.medicine_movements()
returns table (med_id uuid, qty integer, created_at timestamptz, user_id uuid)
language sql stable security definer set search_path = public as $$
  select w.med_id, w.qty, w.created_at,
         case when w.user_id = auth.uid() then w.user_id end
  from public.withdrawals w
  where public.is_admin();
$$;
revoke execute on function public.medicine_movements() from public, anon;
grant execute on function public.medicine_movements() to authenticated;
