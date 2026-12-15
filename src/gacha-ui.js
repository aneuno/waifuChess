import { getGachaData, summon } from "./services/gacha.js";
import { showModal, toast } from "./main.js";

const rarityOrder = { UR:0, SSR:1, SR:2, R:3 };
const rarityName = { UR:"Ultra Rare", SSR:"Super Rare", SR:"Rare+", R:"Rare" };
const safe = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

export async function openSummons(defaultBanner = "waifu") {
  try {
    const data = await getGachaData();
    const bannerInfo = {
      waifu:{title:"Waifu Summon",desc:"Recruit a new character for your collection.",cost:"160"},
      skin:{title:"Skin Summon",desc:"Unlock alternate outfits for characters you own.",cost:"120"},
      card:{title:"Card Summon",desc:"Collect illustrated character cards.",cost:"100"}
    };
    const banners = ["waifu","skin","card"].map(type => {
      const banner = data.banners.find(x=>x.banner_type===type);
      const rates = data.rates.filter(x=>x.banner_type===type).sort((a,b)=>(rarityOrder[a.rarity]??9)-(rarityOrder[b.rarity]??9));
      const info = bannerInfo[type];
      const pool = type==="waifu" ? data.waifus : type==="skin" ? data.skins : data.cards;
      const poolReady = rates.length > 0 && rates.filter(r=>Number(r.rate)>0).every(r=>pool.some(item=>item.rarity===r.rarity));
      const unavailable = !banner || !poolReady;
      return `<article class="summon-card summon-${type}"><div class="summon-art"><span>${type==="waifu"?"✦":type==="skin"?"❖":"▧"}</span><small>LIMITLESS COLLECTION</small></div><div class="summon-card-body"><h3>${info.title}</h3><p>${info.desc}</p><div class="rates">${rates.map(r=>`<span class="rarity-${r.rarity}">${r.rarity} ${Number(r.rate).toFixed(0)}%</span>`).join("")}</div><button class="btn btn-primary" data-summon="${type}" ${unavailable?"disabled":""}>${unavailable?"Catalog coming soon":`Summon · ${banner.cost} ✦`}</button></div></article>`;
    }).join("");
    showModal(`<div class="summon-heading"><div><div class="eyebrow">THE COLLECTION</div><h2>Summon banners</h2><p>Every summon is processed securely. Your gems and rewards are saved to your account.</p></div><div class="gem-balance">✦ <strong>${data.gems}</strong><small>GEMS</small></div></div><div class="summon-grid">${banners}</div><p class="summon-note">Rates are displayed before every summon. Character and item pools will appear as soon as the catalog is populated.</p>`,"game-modal summon-modal");
    document.querySelectorAll("[data-summon]").forEach(button=>button.onclick=async()=>{
      button.disabled=true;
      try {
        const result=await summon(button.dataset.summon);
        const pool=[...data.waifus,...data.skins,...data.cards];
        const item=pool.find(x=>x.id===result.item_id);
        showModal(`<div class="eyebrow">SUMMON RESULT</div><h2 class="rarity-${safe(result.rarity)}">${safe(rarityName[result.rarity]||result.rarity)}!</h2><div class="summon-result"><div class="result-art">${item?.image_url?`<img src="${safe(item.image_url)}" alt="">`:"✦"}</div><h3>${safe(item?.name||"New collection item")}</h3><p>${result.duplicate?"Duplicate acquired · Quantity increased":"Added to your collection"}</p><strong>✦ ${result.gems_remaining} gems remaining</strong></div><button class="btn btn-primary" id="summonAgain">Back to banners</button>`,"game-modal summon-modal");
        document.getElementById("summonAgain").onclick=()=>openSummons();
      } catch(error) { toast(error.message,"error"); button.disabled=false; }
    });
  } catch(error) { toast(error.message,"error"); }
}

export async function openInventory() {
  try {
    const data=await getGachaData();
    const catalog={waifu:data.waifus,skin:data.skins,card:data.cards};
    const labels={waifu:"Waifus",skin:"Skins",card:"Cards"};
    const items=data.inventory.map(entry=>{
      const item=catalog[entry.item_type]?.find(x=>x.id===entry.item_id);
      if(!item)return "";
      return `<article class="inventory-item"><div class="inventory-image">${item.image_url?`<img src="${safe(item.image_url)}" alt="">`:"✦"}</div><div><strong>${safe(item.name)}</strong><small>${safe(labels[entry.item_type])} · ${safe(item.rarity)}</small></div><span>×${entry.quantity}</span></article>`;
    }).join("");
    showModal(`<div class="eyebrow">YOUR ACCOUNT</div><h2>Your collection</h2><p>Every character, skin and card you own. Duplicates are stored as quantities.</p><div class="inventory-balance">✦ ${data.gems} gems</div><div class="inventory-list">${items||'<div class="empty-state">Your collection is empty. Visit the summon banners to get started.</div>'}</div>`,"game-modal inventory-modal");
  } catch(error) { toast(error.message,"error"); }
}
