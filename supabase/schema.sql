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
  insert into public.withdrawals (med_id, qty) values (p_med, p_qty);
end;
$$;

grant execute on function public.withdraw(uuid, integer) to anon, authenticated;

-- الأمان على مستوى الصفوف
alter table public.medicines enable row level security;
alter table public.withdrawals enable row level security;
alter table public.admins enable row level security;

-- الجميع يقرأ الأدوية والسحوبات
create policy "read medicines" on public.medicines for select using (true);
create policy "read withdrawals" on public.withdrawals for select using (true);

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
