import { getCachedCosmetics, preloadCosmetics } from "./services/cosmetics.js";
import { toast } from "./main.js";

const safe = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pieceName = type => type && type!=="all" ? ({k:"King",q:"Queen",r:"Rook",b:"Bishop",n:"Knight",p:"Pawn"}[type] || type) : "Full chess set";
const chessCard = item => `<article class="cosmetic-item"><img src="${safe(item.image_url)}" alt="${safe(item.name)}" loading="lazy"><strong>${safe(item.name)}</strong><small>${safe(pieceName(item.piece_type))}</small></article>`;
const cardCard = item => `<article class="cosmetic-item"><img src="${safe(item.image_url)}" alt="${safe(item.name)}" loading="lazy"><strong>${safe(item.name)}</strong><small>Card appearance</small></article>`;

function render(target, data, collection=false) {
  if (!data) return;
  const items = [...data.chessSkins.map(chessCard), ...data.cardAppearances.map(cardCard)];
  target.innerHTML = collection
    ? (items.length ? `<div class="cosmetic-grid">${items.join("")}</div>` : '<div class="empty-state">Your collection is empty.</div>')
    : `<section class="cosmetic-category"><h3>Chess piece skins</h3><div class="cosmetic-grid">${data.chessSkins.map(chessCard).join("") || '<div class="empty-state">No chess piece skins available.</div>'}</div></section><section class="cosmetic-category"><h3>Card appearances</h3><div class="cosmetic-grid">${data.cardAppearances.map(cardCard).join("") || '<div class="empty-state">No card appearances available.</div>'}</div></section>`;
}

async function show(targetId, collection=false) {
  const target = document.getElementById(targetId);
  if (!target) return;
  const cached = getCachedCosmetics();
  if (cached) render(target,cached,collection);
  else target.innerHTML = '<div class="empty-state">Loading…</div>';
  try {
    const data = await preloadCosmetics();
    render(target,data,collection);
  } catch (error) {
    if (!cached) target.innerHTML = `<div class="empty-state">Unable to load cosmetics: ${safe(error.message)}</div>`;
    toast(error.message,"error");
  }
}

export function openCosmeticsPage() { return show("cosmeticsContent",false); }
export function openCollectionPage() { return show("collectionContent",true); }
