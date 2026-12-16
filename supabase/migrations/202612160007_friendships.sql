create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  user_low uuid not null references auth.users(id) on delete cascade,
  user_high uuid not null references auth.users(id) on delete cascade,
  requested_by uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint friendships_ordered_users check (user_low < user_high),
  constraint friendships_requester_is_member check (requested_by = user_low or requested_by = user_high),
  constraint friendships_no_self check (user_low <> user_high),
  constraint friendships_unique_pair unique (user_low,user_high)
);
create index if not exists friendships_user_low_status_idx on public.friendships(user_low,status);
create index if not exists friendships_user_high_status_idx on public.friendships(user_high,status);
alter table public.friendships enable row level security;
drop policy if exists "Users can read their own friendships" on public.friendships;
create policy "Users can read their own friendships" on public.friendships for select to authenticated using ((select auth.uid()) = user_low or (select auth.uid()) = user_high);
revoke all on public.friendships from anon, authenticated;
grant select on public.friendships to authenticated;

create or replace function public.send_friend_request(p_target_user_id uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid(); v_low uuid; v_high uuid; v_existing public.friendships%rowtype; v_id uuid;
begin
 if v_me is null then raise exception 'You must be signed in.'; end if;
 if p_target_user_id is null or p_target_user_id = v_me then raise exception 'You cannot add yourself.'; end if;
 if not exists (select 1 from public.profiles where id = p_target_user_id) then raise exception 'Player not found.'; end if;
 v_low := least(v_me,p_target_user_id); v_high := greatest(v_me,p_target_user_id);
 select * into v_existing from public.friendships where user_low=v_low and user_high=v_high for update;
 if found then
  if v_existing.status = 'accepted' then raise exception 'You are already friends.'; end if;
  if v_existing.requested_by = v_me then raise exception 'Friend request already sent.'; end if;
  raise exception 'This player has already sent you a request. Accept it from your incoming requests.';
 end if;
 insert into public.friendships(user_low,user_high,requested_by,status) values(v_low,v_high,v_me,'pending') returning id into v_id;
 return v_id;
end; $$;

create or replace function public.respond_friend_request(p_request_id uuid,p_accept boolean) returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
 if v_me is null then raise exception 'You must be signed in.'; end if;
 if p_accept then
  update public.friendships set status='accepted',updated_at=now() where id=p_request_id and status='pending' and (user_low=v_me or user_high=v_me) and requested_by<>v_me;
  if not found then raise exception 'This incoming request is no longer available.'; end if;
 else
  delete from public.friendships where id=p_request_id and status='pending' and (user_low=v_me or user_high=v_me) and requested_by<>v_me;
  if not found then raise exception 'This incoming request is no longer available.'; end if;
 end if;
end; $$;

create or replace function public.cancel_friend_request(p_target_user_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
 if v_me is null then raise exception 'You must be signed in.'; end if;
 delete from public.friendships where status='pending' and requested_by=v_me and ((user_low=v_me and user_high=p_target_user_id) or (user_high=v_me and user_low=p_target_user_id));
 if not found then raise exception 'Sent request not found.'; end if;
end; $$;

create or replace function public.remove_friend(p_target_user_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
 if v_me is null then raise exception 'You must be signed in.'; end if;
 delete from public.friendships where status='accepted' and ((user_low=v_me and user_high=p_target_user_id) or (user_high=v_me and user_low=p_target_user_id));
 if not found then raise exception 'Friend not found.'; end if;
end; $$;

revoke all on function public.send_friend_request(uuid) from public,anon;
revoke all on function public.respond_friend_request(uuid,boolean) from public,anon;
revoke all on function public.cancel_friend_request(uuid) from public,anon;
revoke all on function public.remove_friend(uuid) from public,anon;
grant execute on function public.send_friend_request(uuid) to authenticated;
grant execute on function public.respond_friend_request(uuid,boolean) to authenticated;
grant execute on function public.cancel_friend_request(uuid) to authenticated;
grant execute on function public.remove_friend(uuid) to authenticated;
