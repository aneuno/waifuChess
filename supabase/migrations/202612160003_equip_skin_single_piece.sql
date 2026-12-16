-- Equip a chess skin on exactly one selected piece type.
alter table public.player_cosmetic_equipment
  add column if not exists chess_skin_piece_type text not null default 'q'
  check (chess_skin_piece_type in ('k','q','r','b','n','p'));

drop function if exists public.equip_cosmetic(text,text);

create or replace function public.equip_cosmetic(
  p_cosmetic_type text,
  p_cosmetic_id text,
  p_piece_type text default 'q'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_skin_piece_type text;
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if p_cosmetic_type='skin' then
    if p_piece_type not in ('k','q','r','b','n','p') then raise exception 'Choose one valid chess piece.'; end if;
    select piece_type into v_skin_piece_type from public.chess_piece_skins where id=p_cosmetic_id and enabled;
    if not found then raise exception 'This chess skin is unavailable.'; end if;
    if v_skin_piece_type <> 'all' and v_skin_piece_type <> p_piece_type then raise exception 'This skin cannot be equipped on that piece type.'; end if;
    if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='skin' and item_id=p_cosmetic_id) then
      raise exception 'You do not own this chess skin.';
    end if;
    insert into public.player_cosmetic_equipment(user_id,chess_skin_id,chess_skin_piece_type)
    values(v_uid,p_cosmetic_id,p_piece_type)
    on conflict(user_id) do update set chess_skin_id=excluded.chess_skin_id,chess_skin_piece_type=excluded.chess_skin_piece_type,updated_at=now();
  elsif p_cosmetic_type='card' then
    if not exists(select 1 from public.card_appearances where id=p_cosmetic_id and enabled) then raise exception 'This card appearance is unavailable.'; end if;
    if not exists(select 1 from public.player_inventory where user_id=v_uid and item_type='card' and item_id=p_cosmetic_id) then
      raise exception 'You do not own this card appearance.';
    end if;
    insert into public.player_cosmetic_equipment(user_id,card_appearance_id)
    values(v_uid,p_cosmetic_id)
    on conflict(user_id) do update set card_appearance_id=excluded.card_appearance_id,updated_at=now();
  else
    raise exception 'Invalid cosmetic type.';
  end if;
  return jsonb_build_object('success',true,'type',p_cosmetic_type,'id',p_cosmetic_id,
    'piece_type',case when p_cosmetic_type='skin' then p_piece_type else null end);
end;
$function$;
revoke all on function public.equip_cosmetic(text,text,text) from public, anon;
grant execute on function public.equip_cosmetic(text,text,text) to authenticated;
