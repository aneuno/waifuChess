-- Real cosmetic gacha: separate piece-skin and card-appearance banners.
alter table public.chess_piece_skins
  add column if not exists rarity text not null default 'R'
  check (rarity in ('R','SR','SSR','UR'));
alter table public.card_appearances
  add column if not exists rarity text not null default 'R'
  check (rarity in ('R','SR','SSR','UR'));

update public.chess_piece_skins set rarity='R' where id='first-character';

create table if not exists public.player_cosmetic_equipment (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chess_skin_id text references public.chess_piece_skins(id) on delete set null,
  card_appearance_id text references public.card_appearances(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.player_cosmetic_equipment enable row level security;
drop policy if exists "Players read own cosmetic equipment" on public.player_cosmetic_equipment;
create policy "Players read own cosmetic equipment"
  on public.player_cosmetic_equipment for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.player_cosmetic_equipment from anon, authenticated;
grant select on public.player_cosmetic_equipment to authenticated;

update public.summon_banners set enabled=false where banner_type='waifu';
update public.summon_banners set enabled=true where banner_type in ('skin','card');

create or replace function public.perform_cosmetic_summon(p_banner_type text, p_count integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_cost integer;
  v_balance bigint;
  v_total_rate numeric;
  v_roll numeric;
  v_cursor numeric;
  v_rarity text;
  v_item_id text;
  v_item_type text := p_banner_type;
  v_quantity integer;
  v_duplicate boolean;
  v_pull jsonb;
  v_pulls jsonb := '[]'::jsonb;
  v_rate record;
  v_i integer;
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if p_banner_type not in ('skin','card') then raise exception 'Invalid cosmetic banner.'; end if;
  if p_count is null or p_count not in (1,10) then raise exception 'Choose one or ten pulls.'; end if;

  select cost into v_cost from public.summon_banners
  where banner_type=p_banner_type and enabled=true;
  if not found then raise exception 'This banner is unavailable.'; end if;

  select gems into v_balance from public.profiles where id=v_uid for update;
  if not found then raise exception 'Player profile not found.'; end if;
  if v_balance < (v_cost::bigint * p_count) then raise exception 'Not enough gems.'; end if;

  select coalesce(sum(sr.rate),0) into v_total_rate
  from public.summon_rates sr
  where sr.banner_type=p_banner_type
    and ((p_banner_type='skin' and exists(select 1 from public.chess_piece_skins s where s.enabled and s.rarity=sr.rarity))
      or (p_banner_type='card' and exists(select 1 from public.card_appearances c where c.enabled and c.rarity=sr.rarity)));
  if v_total_rate <= 0 then raise exception 'No cosmetic is available in this banner yet.'; end if;

  for v_i in 1..p_count loop
    v_roll := random() * v_total_rate;
    v_cursor := 0;
    v_rarity := null;
    for v_rate in
      select sr.rarity,sr.rate from public.summon_rates sr
      where sr.banner_type=p_banner_type
        and ((p_banner_type='skin' and exists(select 1 from public.chess_piece_skins s where s.enabled and s.rarity=sr.rarity))
          or (p_banner_type='card' and exists(select 1 from public.card_appearances c where c.enabled and c.rarity=sr.rarity)))
      order by case sr.rarity when 'R' then 1 when 'SR' then 2 when 'SSR' then 3 when 'UR' then 4 else 5 end
    loop
      v_cursor := v_cursor + v_rate.rate;
      if v_roll < v_cursor then v_rarity := v_rate.rarity; exit; end if;
    end loop;
    if v_rarity is null then raise exception 'Unable to determine reward rarity.'; end if;

    if p_banner_type='skin' then
      select s.id into v_item_id from public.chess_piece_skins s where s.enabled and s.rarity=v_rarity order by random() limit 1;
    else
      select c.id into v_item_id from public.card_appearances c where c.enabled and c.rarity=v_rarity order by random() limit 1;
    end if;
    if v_item_id is null then raise exception 'No reward exists for rarity %.',v_rarity; end if;

    insert into public.player_inventory(user_id,item_type,item_id,quantity)
    values(v_uid,v_item_type,v_item_id,1)
    on conflict(user_id,item_type,item_id)
    do update set quantity=public.player_inventory.quantity+1
    returning quantity into v_quantity;
    v_duplicate := v_quantity > 1;

    insert into public.summon_history(user_id,banner_type,item_type,item_id,rarity,duplicate)
    values(v_uid,p_banner_type,v_item_type,v_item_id,v_rarity,v_duplicate);

    if p_banner_type='skin' then
      v_pull := jsonb_build_object('type','skin','id',v_item_id,'name',(select name from public.chess_piece_skins where id=v_item_id),'image_url',(select image_url from public.chess_piece_skins where id=v_item_id),'piece_type',(select piece_type from public.chess_piece_skins where id=v_item_id),'rarity',v_rarity,'duplicate',v_duplicate,'quantity',v_quantity);
    else
      v_pull := jsonb_build_object('type','card','id',v_item_id,'name',(select name from public.card_appearances where id=v_item_id),'image_url',(select image_url from public.card_appearances where id=v_item_id),'rarity',v_rarity,'duplicate',v_duplicate,'quantity',v_quantity);
    end if;
    v_pulls := v_pulls || jsonb_build_array(v_pull);
  end loop;

  update public.profiles set gems=gems-(v_cost::bigint*p_count) where id=v_uid returning gems into v_balance;
  return jsonb_build_object('banner_type',p_banner_type,'count',p_count,'cost',v_cost*p_count,'pulls',v_pulls,'gems_remaining',v_balance);
end;
$function$;

create or replace function public.equip_cosmetic(p_cosmetic_type text, p_cosmetic_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if p_cosmetic_type='skin' then
    if not exists(select 1 from public.chess_piece_skins where id=p_cosmetic_id and enabled) then raise exception 'This chess skin is unavailable.'; end if;
    if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='skin' and item_id=p_cosmetic_id) then raise exception 'You do not own this chess skin.'; end if;
    insert into public.player_cosmetic_equipment(user_id,chess_skin_id) values(v_uid,p_cosmetic_id)
    on conflict(user_id) do update set chess_skin_id=excluded.chess_skin_id,updated_at=now();
  elsif p_cosmetic_type='card' then
    if not exists(select 1 from public.card_appearances where id=p_cosmetic_id and enabled) then raise exception 'This card appearance is unavailable.'; end if;
    if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='card' and item_id=p_cosmetic_id) then raise exception 'You do not own this card appearance.'; end if;
    insert into public.player_cosmetic_equipment(user_id,card_appearance_id) values(v_uid,p_cosmetic_id)
    on conflict(user_id) do update set card_appearance_id=excluded.card_appearance_id,updated_at=now();
  else raise exception 'Invalid cosmetic type.';
  end if;
  return jsonb_build_object('success',true,'type',p_cosmetic_type,'id',p_cosmetic_id);
end;
$function$;

revoke all on function public.perform_cosmetic_summon(text,integer) from public,anon;
grant execute on function public.perform_cosmetic_summon(text,integer) to authenticated;
revoke all on function public.equip_cosmetic(text,text) from public,anon;
grant execute on function public.equip_cosmetic(text,text) to authenticated;
grant select on public.chess_piece_skins,public.card_appearances to anon,authenticated;
