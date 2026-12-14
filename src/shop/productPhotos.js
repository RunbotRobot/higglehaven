// #5286 slice 4: a seller's own photos of a product, shown behind More on the product's card under "Photos from the seller" so a
// flaw of the generated model is not read as a defect of the product. A tap opens one large over the world, with its close
// button in the upper right and Escape; the card over the world does not grow (the photos live inside More). Fetched when More
// is first opened for a product and kept for the session; a product with none, or a request that fails, shows nothing.
import { fetchProductPhotos } from '../api.js';

const viewerEl = document.getElementById('product-photo-viewer');
const viewerImgEl = document.getElementById('product-photo-viewer-img');
const viewerCloseEl = document.getElementById('product-photo-viewer-close');

const cache = new Map(); // templateId -> Promise<photos[]>

function photosFor(templateId) {
  if (!cache.has(templateId)) {
    cache.set(templateId, fetchProductPhotos(templateId).catch(() => { cache.delete(templateId); return []; }));
  }
  return cache.get(templateId);
}

// One block of photos for one card: Shop's product card and Build's item card each make theirs over their own elements.
export function createCardPhotos(blockEl, listEl) {
  function clear() {
    blockEl.hidden = true;
    listEl.replaceChildren();
  }
  // Fills the block for `templateId`; `stillWanted()` says whether the card still shows that product when the answer arrives.
  async function show(templateId, productName, stillWanted) {
    if (!templateId) return false;
    const photos = await photosFor(templateId);
    if (!stillWanted() || photos.length === 0) return false;
    listEl.replaceChildren(...photos.map((photo, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'product-card-photo';
      button.setAttribute('aria-label', `Open photo ${index + 1} of ${photos.length} of ${productName}`);
      const img = document.createElement('img');
      img.src = photo.imageUrl;
      img.alt = '';
      img.loading = 'lazy';
      button.appendChild(img);
      button.addEventListener('click', () => openViewer(photo.imageUrl, `Photo ${index + 1} of ${productName}`, button));
      return button;
    }));
    blockEl.hidden = false;
    return true;
  }
  return { clear, show };
}

let returnFocusEl = null;
function openViewer(src, alt, fromEl) {
  returnFocusEl = fromEl;
  viewerImgEl.src = src;
  viewerImgEl.alt = alt;
  viewerEl.hidden = false;
  viewerCloseEl.focus({ preventScroll: true });
}
export function closeViewer() {
  if (viewerEl.hidden) return false;
  viewerEl.hidden = true;
  viewerImgEl.removeAttribute('src');
  returnFocusEl?.focus?.({ preventScroll: true });
  returnFocusEl = null;
  return true;
}
viewerCloseEl.addEventListener('click', closeViewer);
// A tap on the dim area round the picture closes it too.
viewerEl.addEventListener('click', (event) => { if (event.target === viewerEl) closeViewer(); });
// Escape closes the photo first; preventDefault tells the card's own Escape handler this one is used.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && closeViewer()) event.preventDefault();
});

// Shop's product card.
const shopPhotos = createCardPhotos(document.getElementById('product-card-photos'), document.getElementById('product-card-photos-list'));
export const clearCardPhotos = shopPhotos.clear;
export const showCardPhotos = shopPhotos.show;
