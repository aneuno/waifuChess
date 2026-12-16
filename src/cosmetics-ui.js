import {
  getCachedCosmetics, preloadCosmetics, getPlayerCosmetics,
  performCosmeticSummon, equipCosmetic
} from "./services/cosmetics.js";

const safe = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pieceName = type => type && type!=="all" ? ({k:"King",q:"Queen",r:"Rook",b:"Bishop",n:"Knight",p:"Pawn"}[type] || type) : "Full chess set";
const rarityOrder = ["R","SR","SSR","UR"];
const rarityName = {R:"Rare",SR:"Super Rare",SSR:"Super Super Rare",UR:"Ultra Rare"};

function activeRates(data,type) {
  const items = type === "skin" ? data.chessSkins : data.cardAppearances;
  const available = new Set(items.map(item=>item.rarity));
  const rows = data.rates.filter(row=>row.banner_type===type && available.has(row.rarity));
  const total = rows.reduce((sum,row)=>sum+Number(row.rate),0);
  if (!total) return "No rewards available yet.";
  return rows.sort((a,b)=>rarityOrder.indexOf(a.rarity)-rarityOrder.indexOf(b.rarity))
    .map(row=>`${rarityName[row.rarity] || row.rarity} ${(Number(row.rate)/total*100).toFixed(2).replace(/\.00$/,"")}%`).join(" · ");
}

function bannerCost(data,type) {
  return Number(data.banners.find(row=>row.banner_type===type)?.cost ?? (type==="skin"?120:100));
}

function ownedCards(data,player,type) {
  const source = type==="skin" ? data.chessSkins : data.cardAppearances;
  const itemType = type==="skin" ? "skin" : "card";
  return player.inventory.filter(row=>row.item_type===itemType).map(row=>{
    const item = source.find(entry=>entry.id===row.item_id);
    return item ? {...item,quantity:row.quantity} : null;
  }).filter(Boolean);
}

function bindSummons(target) {
  target.querySelectorAll("[data-summon]").forEach(button=>button.addEventListener("click",()=>runSummon(target,button.dataset.summon,Number(button.dataset.count))));
}

async function runSummon(target,type,count) {
  const result = target.querySelector("#gachaResult");
  const buttons = [...target.querySelectorAll("[data-summon]")];
  buttons.forEach(button=>button.disabled=true);
  if (result) result.innerHTML = '<div class="empty-state">Summoning…</div>';
  try {
    const reward = await performCosmeticSummon(type,count);
    await show("cosmeticsContent",false);
    const output = document.getElementById("gachaResult");
    if (output) output.innerHTML = `<div class="gacha-results">${reward.pulls.map(item=>`<article class="gacha-result rarity-${safe(item.rarity)}"><img src="${safe(item.image_url)}" alt=""><div><strong>${safe(item.name)}</strong><small>${safe(rarityName[item.rarity] || item.rarity)} · ${item.duplicate?"Duplicate":"New unlock"} · ×${item.quantity}</small></div></article>`).join("")}</div><p class="gacha-balance">Remaining balance: ${Number(reward.gems_remaining).toLocaleString("en-US")} gems</p>`;
  } catch(error) {
    if (result) result.innerHTML = `<div class="empty-state gacha-error">${safe(error.message)}</div>`;
    buttons.forEach(button=>button.disabled=false);
  }
}

async function runUnequipSkin(target) {
  const status = target.querySelector("#collectionStatus");
  const button = target.querySelector("[data-unequip-skin]");
  if (button) button.disabled = true;
  if (status) status.textContent = "Restoring the default appearance…";
  try {
    const { unequipChessSkin } = await import("./services/cosmetics.js");
    await unequipChessSkin();
    await show("collectionContent",true);
  } catch(error) {
    if (status) status.textContent = error.message;
    if (button) button.disabled = false;
  }
}

async function runEquip(target,type,id,pieceType="q") {
  const status = target.querySelector("#collectionStatus");
  const buttons = [...target.querySelectorAll("[data-equip]")];
  buttons.forEach(button=>button.disabled=true);
  if (status) status.textContent = "Equipping…";
  try {
    await equipCosmetic(type,id,pieceType);
    await show("collectionContent",true);
  } catch(error) {
    if (status) status.textContent = error.message;
    buttons.forEach(button=>button.disabled=false);
  }
}

function renderGacha(target,data,player) {
  const signedOut = !player.signedIn;
  const makeBanner = (type,title,subtitle,items) => {
    const cost = bannerCost(data,type);
    const available = items.length>0;
    const rates = activeRates(data,type);
    const preview = items[0];
    return `<article class="gacha-banner gacha-${type}">
      <div class="gacha-banner-art">${preview? `<img src="${safe(preview.image_url)}" alt="">` : `<span>${type==="skin"?"♞":"♠"}</span>`}</div>
      <div class="gacha-banner-info"><div class="eyebrow">${type==="skin"?"PIECE SKIN SUMMON":"CARD APPEARANCE SUMMON"}</div><h3>${title}</h3><p>${subtitle}</p>
      <div class="gacha-rates"><strong>Drop rates</strong><span>${safe(rates)}</span></div>
      <div class="gacha-banner-bottom"><span class="gacha-cost">${cost} gems / pull</span><div class="gacha-actions">
        <button class="btn btn-primary" data-summon="${type}" data-count="1" ${signedOut||!available?"disabled":""}>Summon ×1</button>
        <button class="btn btn-outline" data-summon="${type}" data-count="10" ${signedOut||!available?"disabled":""}>Summon ×10</button>
      </div></div>
      ${!available?'<small class="gacha-unavailable">No rewards in this banner yet.</small>':""}
      </div></article>`;
  };
  target.innerHTML = `<div class="gacha-wallet"><span>YOUR GEMS</span><strong>${player.signedIn?Number(player.gems).toLocaleString("en-US"):"—"}</strong>${signedOut?'<small>Log in to summon and save rewards.</small>':""}</div>
    <div class="gacha-banner-grid">${makeBanner("skin","Piece Skin Gacha","Unlock unique artwork for your chess pieces.",data.chessSkins)}${makeBanner("card","Card Appearance Gacha","Unlock custom card backs and card artwork.",data.cardAppearances)}</div>
    <div id="gachaResult" class="gacha-result-area" aria-live="polite"></div>`;
  bindSummons(target);
}

function renderCollection(target,data,player) {
  if (!player.signedIn) {
    target.innerHTML = '<div class="empty-state">Log in to see your personal collection.</div>';
    return;
  }
  const skins = ownedCards(data,player,"skin");
  const cards = ownedCards(data,player,"card");
  const equippedSkin = player.equipment?.chess_skin_id || null;
  const equippedPiece = player.equipment?.chess_skin_piece_type || "q";
  const equippedCard = player.equipment?.card_appearance_id;
  const pieceTypes = ["k","q","r","b","n","p"];
  const pieceGlyph = {k:"♚",q:"♛",r:"♜",b:"♝",n:"♞",p:"♟"};
  let selectedPiece = equippedPiece;

  const renderWardrobe = () => {
    const active = skins.find(item=>item.id===equippedSkin);
    const compatible = skins.filter(item=>!item.piece_type || item.piece_type==="all" || item.piece_type===selectedPiece);
    const selectedIsActive = equippedSkin && equippedPiece===selectedPiece;
    target.innerHTML = `<div class="gacha-wallet"><span>YOUR GEMS</span><strong>${Number(player.gems).toLocaleString("en-US")}</strong></div>
      <div id="collectionStatus" class="collection-status" aria-live="polite"></div>
      <section class="wardrobe-screen">
        <header class="wardrobe-header"><div><span class="eyebrow">PERSONALIZE YOUR CHESS SET</span><h2>Piece wardrobe</h2><p>Select a piece, then choose its appearance.</p></div><span class="wardrobe-count">${skins.length} SKINS OWNED</span></header>
        <div class="wardrobe-layout">
          <section class="wardrobe-preview-panel">
            <div class="wardrobe-preview-stage ${selectedIsActive?"has-skin":""}">
              ${selectedIsActive&&active?'<img class="wardrobe-preview-image" src="'+safe(active.image_url)+'" alt="'+safe(active.name)+'">':'<div class="wardrobe-default-piece">'+pieceGlyph[selectedPiece]+'</div>'}
              <span class="wardrobe-preview-label">${selectedIsActive&&active?"EQUIPPED SKIN":"ORIGINAL APPEARANCE"}</span>
            </div>
            <div class="wardrobe-preview-details"><span class="eyebrow">SELECTED PIECE</span><h3>${pieceName(selectedPiece)}</h3><p>${selectedIsActive&&active?safe(active.name):"Classic WaifuChess design"}</p><span class="wardrobe-state">${selectedIsActive?"● CUSTOM APPEARANCE ACTIVE":"● ORIGINAL APPEARANCE ACTIVE"}</span></div>
          </section>
          <aside class="wardrobe-controls">
            <section class="wardrobe-piece-picker"><div class="wardrobe-column-heading"><span class="eyebrow">01 / SELECT PIECE</span><small>Choose which piece to customize</small></div>
              <div class="wardrobe-piece-grid">${pieceTypes.map(type=>'<button class="wardrobe-piece-button '+(selectedPiece===type?"selected":"")+'" data-select-piece="'+type+'" aria-pressed="'+(selectedPiece===type)+'"><span>'+pieceGlyph[type]+'</span><small>'+pieceName(type)+'</small></button>').join("")}</div>
            </section>
            <section class="wardrobe-skin-picker"><div class="wardrobe-column-heading"><span class="eyebrow">02 / SELECT APPEARANCE</span><small>Only your unlocked skins are shown</small></div>
              <div class="wardrobe-skin-list">
                <button class="wardrobe-skin-option ${!selectedIsActive?"selected":""}" data-select-default><span class="wardrobe-option-art default-option-art">${pieceGlyph[selectedPiece]}</span><span class="wardrobe-option-copy"><strong>Original</strong><small>Classic chess appearance</small></span><span class="wardrobe-option-check">${!selectedIsActive?"✓":""}</span></button>
                ${compatible.map(item=>'<button class="wardrobe-skin-option '+(selectedIsActive&&item.id===equippedSkin?"selected":"")+'" data-select-skin="'+safe(item.id)+'"><span class="wardrobe-option-art"><img src="'+safe(item.image_url)+'" alt="" loading="lazy"></span><span class="wardrobe-option-copy"><strong>'+safe(item.name)+'</strong><small>'+safe(rarityName[item.rarity]||item.rarity)+' · ×'+item.quantity+'</small></span><span class="wardrobe-option-check">'+(selectedIsActive&&item.id===equippedSkin?"✓":"")+'</span></button>').join("")}
                ${compatible.length?"":'<p class="wardrobe-no-skins">No unlocked skins for this piece yet.</p>'}
              </div>
            </section>
          </aside>
        </div>
      </section>
      <section class="cosmetic-category wardrobe-cards-section"><h3>Card appearances <span>${cards.length}</span></h3><div class="cosmetic-grid">${cards.map(item=>'<article class="cosmetic-item owned-cosmetic"><img src="'+safe(item.image_url)+'" alt="'+safe(item.name)+'" loading="lazy"><strong>'+safe(item.name)+'</strong><small>Card appearance · '+safe(rarityName[item.rarity]||item.rarity)+' · ×'+item.quantity+'</small>'+(item.id===equippedCard?'<span class="equipped-label">EQUIPPED</span>':"")+'<button class="btn btn-outline btn-small" data-equip-card="'+safe(item.id)+'">Equip</button></article>').join("")||'<div class="empty-state">No card appearances unlocked yet.</div>'}</div></section>`;
    target.querySelectorAll("[data-select-piece]").forEach(button=>button.addEventListener("click",()=>{selectedPiece=button.dataset.selectPiece;renderWardrobe();}));
    target.querySelector("[data-select-default]")?.addEventListener("click",async()=>{
      if (!equippedSkin || equippedPiece!==selectedPiece) { renderWardrobe(); return; }
      await runUnequipSkin(target);
    });
    target.querySelectorAll("[data-select-skin]").forEach(button=>button.addEventListener("click",()=>runEquip(target,"skin",button.dataset.selectSkin,selectedPiece)));
    target.querySelectorAll("[data-equip-card]").forEach(button=>button.addEventListener("click",()=>runEquip(target,"card",button.dataset.equipCard)));
  };
  renderWardrobe();
}

async function show(targetId,collection=false) {
  const target = document.getElementById(targetId);
  if (!target) return;
  const cached = getCachedCosmetics();
  if (cached && !collection) renderGacha(target,cached,{signedIn:false,gems:0,inventory:[],equipment:null});
  else target.innerHTML = '<div class="empty-state">Loading…</div>';
  try {
    const [data,player] = await Promise.all([preloadCosmetics(),getPlayerCosmetics()]);
    if (collection) renderCollection(target,data,player);
    else renderGacha(target,data,player);
  } catch(error) {
    target.innerHTML = `<div class="empty-state">Unable to load cosmetics: ${safe(error.message)}</div>`;
  }
}

export function openCosmeticsPage() { return show("cosmeticsContent",false); }
export function openCollectionPage() { return show("collectionContent",true); }
