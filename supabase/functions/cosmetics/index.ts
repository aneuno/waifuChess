import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CATALOG_URL = "https://raw.githubusercontent.com/aneuno/waifuChess/main/catalog/cosmetics.json?v=remove-first-character";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
let catalogCache: any = null;
let catalogCacheAt = 0;

async function getCatalog() {
  if (catalogCache && Date.now() - catalogCacheAt < 60_000) return catalogCache;
  const response = await fetch(CATALOG_URL, {headers:{"Accept":"application/json"}});
  if (!response.ok) throw new Error("The GitHub cosmetic catalogue is unavailable.");
  const catalog = await response.json();
  if (catalog?.version !== 1 || !catalog?.banners?.skin || !catalog?.banners?.card) {
    throw new Error("The GitHub cosmetic catalogue has an invalid format.");
  }
  catalogCache = catalog;
  catalogCacheAt = Date.now();
  return catalog;
}

const json = (body: unknown, status=200) => new Response(JSON.stringify(body), {
  status, headers:{...cors,"Content-Type":"application/json"}
});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok",{headers:cors});
  if (req.method !== "POST") return json({error:"Method not allowed."},405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const authorization = req.headers.get("Authorization");
    if (!url || !anon || !serviceKey || !authorization) return json({error:"Server configuration or authentication missing."},500);

    const userClient = createClient(url,anon,{
      global:{headers:{Authorization:authorization}},
      auth:{persistSession:false,autoRefreshToken:false}
    });
    const {data:userData,error:userError} = await userClient.auth.getUser();
    if (userError || !userData.user) return json({error:"Unauthorized."},401);
    const userId = userData.user.id;

    const body = await req.json();
    const action = String(body?.action || "");
    const catalog = await getCatalog();
    const admin = createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});


    if (action === "room_chess_skins") {
      const roomId = String(body.room_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(roomId)) return json({error:"Invalid room id."},400);

      const {data:room,error:roomError} = await admin.from("rooms")
        .select("id,game_type,status").eq("id",roomId).maybeSingle();
      if (roomError) throw roomError;
      if (!room || room.game_type !== "chess" || room.status !== "playing") {
        return json({error:"Chess room unavailable."},404);
      }

      const {data:membership,error:membershipError} = await admin.from("room_players")
        .select("user_id,seat").eq("room_id",roomId).eq("user_id",userId).maybeSingle();
      if (membershipError) throw membershipError;
      if (!membership) return json({error:"You are not a member of this room."},403);

      const {data:members,error:membersError} = await admin.from("room_players")
        .select("user_id,seat").eq("room_id",roomId);
      if (membersError) throw membersError;
      const memberIds = (members || []).map((member:any)=>member.user_id);
      if (!memberIds.length) return json({skins_by_seat:{}});

      const {data:equipment,error:equipmentError} = await admin.from("player_cosmetic_equipment")
        .select("user_id,chess_skin_id,chess_skin_piece_type").in("user_id",memberIds);
      if (equipmentError) throw equipmentError;

      const skinItems = Array.isArray(catalog.banners.skin.items) ? catalog.banners.skin.items : [];
      const skinsBySeat: Record<string,unknown> = {};
      for (const member of members || []) {
        const equipped = (equipment || []).find((entry:any)=>entry.user_id===member.user_id);
        if (!equipped?.chess_skin_id) continue;
        const item = skinItems.find((entry:any)=>entry.id===equipped.chess_skin_id && entry.enabled!==false);
        if (!item || !item.image_url || !String(item.image_url).startsWith("https://")) continue;
        const selectedPiece = String(equipped.chess_skin_piece_type || "q");
        if (!["k","q","r","b","n","p"].includes(selectedPiece)) continue;
        if (item.piece_type !== "all" && item.piece_type !== selectedPiece) continue;
        skinsBySeat[String(member.seat)] = {
          id:item.id,
          image_url:item.image_url,
          piece_type:item.piece_type,
          equipped_piece_type:selectedPiece
        };
      }
      return json({skins_by_seat:skinsBySeat});
    }

    if (action === "summon") {
      const type = String(body.type || "");
      const count = Number(body.count);
      if (!["skin","card"].includes(type)) return json({error:"Invalid cosmetic banner."},400);
      if (![1,10].includes(count)) return json({error:"Choose one or ten pulls."},400);
      const banner = catalog.banners[type];
      const items = Array.isArray(banner.items) ? banner.items.filter((item:any)=>item.enabled !== false) : [];
      if (!items.length) return json({error:"No cosmetic is available in this banner yet."},400);
      const {data,error} = await admin.rpc("perform_cosmetic_summon_from_catalog",{
        p_user_id:userId,p_banner_type:type,p_count:count,
        p_banner_data:{cost:banner.cost,rates:banner.rates,items}
      });
      if (error) return json({error:error.message},400);
      return json(data);
    }

    if (action === "equip") {
      const type = String(body.type || "");
      const id = String(body.id || "");
      const pieceType = String(body.pieceType || "q");
      if (!["skin","card"].includes(type) || !id) return json({error:"Invalid cosmetic."},400);
      const items = type === "skin" ? catalog.banners.skin.items : catalog.banners.card.items;
      const item = Array.isArray(items) ? items.find((entry:any)=>entry.id===id && entry.enabled!==false) : null;
      if (!item) return json({error:"This cosmetic is not present in the GitHub catalogue."},404);
      if (type === "skin" && !["k","q","r","b","n","p"].includes(pieceType)) return json({error:"Choose one valid chess piece."},400);
      if (type === "skin" && item.piece_type !== "all" && item.piece_type !== pieceType) return json({error:"This skin cannot be equipped on that piece type."},400);
      const {data,error} = await admin.rpc("equip_cosmetic_from_catalog",{
        p_user_id:userId,p_cosmetic_type:type,p_cosmetic_id:id,
        p_piece_type:pieceType,p_catalog_item:item
      });
      if (error) return json({error:error.message},400);
      return json(data);
    }

    return json({error:"Unknown action."},400);
  } catch (error) {
    return json({error:error instanceof Error ? error.message : "Unexpected server error."},500);
  }
});
