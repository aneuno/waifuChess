-- Move cosmetic catalogue authority to GitHub JSON. Keep all player data in Supabase.
-- The old catalogue tables are retained for rollback/history, but are no longer used by the app.

alter table public.player_cosmetic_equipment
  drop constraint if exists player_cosmetic_equipment_chess_skin_id_fkey,
  drop constraint if exists player_cosmetic_equipment_card_appearance_id_fkey;

revoke select on public.chess_piece_skins, public.card_appearances from anon, authenticated;
revoke select on public.summon_banners, public.summon_rates from anon, authenticated;

revoke all on function public.perform_cosmetic_summon(text,integer) from public, anon, authenticated;
revoke all on function public.equip_cosmetic(text,text,text) from public, anon, authenticated;
revoke all on function public.equip_cosmetic(text,text) from public, anon, authenticated;

create or replace function public.perform_cosmetic_summon_from_catalog(
  p_user_id uuid,
  p_banner_type text,
  p_count integer,
  p_banner_data jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_cost integer;
  v_balance bigint;
  v_total_rate numeric := 0;
  v_roll numeric;
  v_cursor numeric;
  v_rarity text;
  v_item jsonb;
  v_item_id text;
  v_item_type text := p_banner_type;
  v_quantity integer;
  v_duplicate boolean;
  v_pulls jsonb := '[]'::jsonb;
  v_pull jsonb;
  v_rate record;
  v_i integer;
begin
  if p_user_id is null then raise exception 'Missing authenticated player.'; end if;
  if p_banner_type not in ('skin','card') then raise exception 'Invalid cosmetic banner.'; end if;
  if p_count is null or p_count not in (1,10) then raise exception 'Choose one or ten pulls.'; end if;
  if jsonb_typeof(p_banner_data->'items') <> 'array' or jsonb_typeof(p_banner_data->'rates') <> 'array' then
    raise exception 'Invalid GitHub catalogue data.';
  end if;

  v_cost := (p_banner_data->>'cost')::integer;
  if v_cost is null or v_cost <= 0 or v_cost > 1000000 then raise exception 'Invalid banner cost.'; end if;

  select coalesce(sum((r.value->>'rate')::numeric),0) into v_total_rate
  from jsonb_array_elements(p_banner_data->'rates') r(value)
  where (r.value->>'rarity') in ('R','SR','SSR','UR')
    and (r.value->>'rate') is not null
    and exists (
      select 1 from jsonb_array_elements(p_banner_data->'items') i(value)
      where coalesce((i.value->>'enabled')::boolean,true)
        and i.value->>'rarity'=r.value->>'rarity'
    );
  if v_total_rate <= 0 then raise exception 'No cosmetic is available in this banner yet.'; end if;

  select gems into v_balance from public.profiles where id=p_user_id for update;
  if not found then raise exception 'Player profile not found.'; end if;
  if v_balance < (v_cost::bigint*p_count) then raise exception 'Not enough gems.'; end if;

  for v_i in 1..p_count loop
    v_roll := random()*v_total_rate;
    v_cursor := 0;
    v_rarity := null;

    for v_rate in
      select r.value->>'rarity' as rarity,(r.value->>'rate')::numeric as rate
      from jsonb_array_elements(p_banner_data->'rates') r(value)
      where (r.value->>'rarity') in ('R','SR','SSR','UR')
        and exists (
          select 1 from jsonb_array_elements(p_banner_data->'items') i(value)
          where coalesce((i.value->>'enabled')::boolean,true)
            and i.value->>'rarity'=r.value->>'rarity'
        )
      order by case r.value->>'rarity' when 'R' then 1 when 'SR' then 2 when 'SSR' then 3 else 4 end
    loop
      v_cursor := v_cursor+v_rate.rate;
      if v_roll < v_cursor then v_rarity:=v_rate.rarity; exit; end if;
    end loop;
    if v_rarity is null then raise exception 'Unable to determine reward rarity.'; end if;

    select i.value into v_item
    from jsonb_array_elements(p_banner_data->'items') i(value)
    where coalesce((i.value->>'enabled')::boolean,true)
      and i.value->>'rarity'=v_rarity
      and nullif(i.value->>'id','') is not null
      and (i.value->>'image_url') like 'https://%'
    order by random() limit 1;
    if v_item is null then raise exception 'No valid reward exists for rarity %.',v_rarity; end if;

    v_item_id := v_item->>'id';
    insert into public.player_inventory(user_id,item_type,item_id,quantity)
    values(p_user_id,v_item_type,v_item_id,1)
    on conflict(user_id,item_type,item_id)
    do update set quantity=public.player_inventory.quantity+1
    returning quantity into v_quantity;
    v_duplicate := v_quantity>1;

    insert into public.summon_history(user_id,banner_type,item_type,item_id,rarity,duplicate)
    values(p_user_id,p_banner_type,v_item_type,v_item_id,v_rarity,v_duplicate);

    v_pull := jsonb_build_object(
      'type',p_banner_type,'id',v_item_id,'name',v_item->>'name',
      'image_url',v_item->>'image_url','piece_type',v_item->>'piece_type',
      'rarity',v_rarity,'duplicate',v_duplicate,'quantity',v_quantity
    );
    v_pulls := v_pulls||jsonb_build_array(v_pull);
  end loop;

  update public.profiles set gems=gems-(v_cost::bigint*p_count)
  where id=p_user_id returning gems into v_balance;

  return jsonb_build_object('banner_type',p_banner_type,'count',p_count,
    'cost',v_cost*p_count,'pulls',v_pulls,'gems_remaining',v_balance);
end;
$function$;

create or replace function public.equip_cosmetic_from_catalog(
  p_user_id uuid,
  p_cosmetic_type text,
  p_cosmetic_id text,
  p_piece_type text,
  p_catalog_item jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_piece_type text;
begin
  if p_user_id is null then raise exception 'Missing authenticated player.'; end if;
  if p_cosmetic_type not in ('skin','card') then raise exception 'Invalid cosmetic type.'; end if;
  if p_catalog_item->>'id' is distinct from p_cosmetic_id
     or coalesce((p_catalog_item->>'enabled')::boolean,true)=false then
    raise exception 'This cosmetic is unavailable.';
  end if;
  if (p_catalog_item->>'image_url') not like 'https://%' then
    raise exception 'Invalid cosmetic image URL.';
  end if;
  if not exists(
    select 1 from public.player_inventory
    where user_id=p_user_id and item_type=p_cosmetic_type and item_id=p_cosmetic_id
  ) then raise exception 'You do not own this cosmetic.'; end if;

  if p_cosmetic_type='skin' then
    v_piece_type := coalesce(p_piece_type,'q');
    if v_piece_type not in ('k','q','r','b','n','p') then raise exception 'Choose one valid chess piece.'; end if;
    if coalesce(p_catalog_item->>'piece_type','all') not in ('all',v_piece_type) then
      raise exception 'This skin cannot be equipped on that piece type.';
    end if;
    insert into public.player_cosmetic_equipment(user_id,chess_skin_id,chess_skin_piece_type)
    values(p_user_id,p_cosmetic_id,v_piece_type)
    on conflict(user_id) do update set chess_skin_id=excluded.chess_skin_id,
      chess_skin_piece_type=excluded.chess_skin_piece_type,updated_at=now();
  else
    insert into public.player_cosmetic_equipment(user_id,card_appearance_id)
    values(p_user_id,p_cosmetic_id)
    on conflict(user_id) do update set card_appearance_id=excluded.card_appearance_id,updated_at=now();
  end if;

  return jsonb_build_object('success',true,'type',p_cosmetic_type,'id',p_cosmetic_id,
    'piece_type',case when p_cosmetic_type='skin' then v_piece_type else null end);
end;
$function$;

revoke all on function public.perform_cosmetic_summon_from_catalog(uuid,text,integer,jsonb) from public, anon, authenticated;
revoke all on function public.equip_cosmetic_from_catalog(uuid,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.perform_cosmetic_summon_from_catalog(uuid,text,integer,jsonb) to service_role;
grant execute on function public.equip_cosmetic_from_catalog(uuid,text,text,text,jsonb) to service_role;
