-- Prefer a social provider's public username when creating a WaifuChess profile.
-- Existing profiles and accounts are not modified.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  desired text;
begin
  desired := coalesce(
    new.raw_user_meta_data->>'username',
    new.raw_user_meta_data->>'user_name',
    new.raw_user_meta_data->>'preferred_username',
    new.raw_user_meta_data->>'name',
    new.raw_user_meta_data->>'full_name',
    split_part(coalesce(new.email, ''), '@', 1),
    'player'
  );
  desired := regexp_replace(lower(desired), '[^a-z0-9_]', '', 'g');
  if char_length(desired) < 3 then
    desired := 'player_' || substr(new.id::text, 1, 6);
  end if;
  desired := substr(desired, 1, 20);
  if exists (select 1 from public.profiles where username = desired) then
    desired := substr(desired, 1, 13) || '_' || substr(new.id::text, 1, 6);
  end if;
  insert into public.profiles(id, username) values (new.id, desired);
  return new;
end;
$$;
