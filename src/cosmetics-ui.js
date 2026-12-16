import { getCosmeticCatalog } from "./services/cosmetics.js";
import { showModal, toast } from "./main.js";

const safe = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const itemCard = item => `<article class="cosmetic-item"><img src="${safe(item.image_url)}" alt="${safe(item.name)}" loading="lazy"><strong>${safe(item.name)}</strong><small>${safe(item.piece_type && item.piece_type!=="all" ? "Chess piece: "+({k:"King",q:"Queen",r:"Rook",b:"Bishop",n:"Knight",p:"Pawn"}[item.piece_type]||item.piece_type) : "Chess piece set")}</small></article>`;

export async function openCollection(category="all") {
  try {
    const data = await getCosmeticCatalog();
    const chess = category==="all" || category==="chess";
    const cards = category==="all" || category==="cards";
    const sections = [];
    if(chess) sections.push(`<h3>Chess piece skins</h3><div class="cosmetic-grid">${data.chessSkins.map(itemCard).join("") || '<div class="empty-state">No chess piece skins yet.</div>'}</div>`);
    if(cards) sections.push(`<h3>Card appearances</h3><div class="cosmetic-grid">${data.cardAppearances.map(item=>`<article class="cosmetic-item"><img src="${safe(item.image_url)}" alt="${safe(item.name)}" loading="lazy"><strong>${safe(item.name)}</strong><small>Card appearance</small></article>`).join("") || '<div class="empty-state">No card appearances yet.</div>'}</div>`);
    showModal(`<div class="eyebrow">YOUR COLLECTION</div><h2>Cosmetics</h2><p>Artwork is loaded directly from its image URL. No image upload or site hosting is required.</p>${sections.join("")}`,"game-modal inventory-modal");
  } catch(error) { toast(error.message,"error"); }
}
