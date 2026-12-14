// #5286 slice 2: the seller's own photos of a product, in My products. A seller adds pictures (a phone's camera roll or camera),
// each is shrunk here to at most 1280 px on its long side as a JPEG before it is sent, and can remove or reorder them later.
// Shoppers' side (the card behind More, Build's catalog) is a later slice. The server's limits are in worker/lib/product-photos.js.
import { fetchProductPhotos, addProductPhoto, removeProductPhoto, reorderProductPhotos } from '../api.js';

export const PHOTO_MAX_SIDE_PX = 1280;
export const PHOTO_MAX_COUNT = 8;
const JPEG_QUALITY = 0.82;

// The size a picture is drawn at: its long side at most `max`, never enlarged, both sides whole pixels and at least 1.
export function fitWithin(width, height, max = PHOTO_MAX_SIDE_PX) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// The order after moving the photo at `index` one place earlier (-1) or later (+1); the same array when it cannot move.
export function movedOrder(ids, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return ids;
  const next = ids.slice();
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export async function shrinkToJpegDataUrl(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    bitmap.close?.();
  }
}

// Builds the panel for one product and returns its element; it loads the photos itself.
export function buildProductPhotosPanel(template) {
  const panel = document.createElement('div');
  panel.className = 'seller-photos';
  const list = document.createElement('div');
  list.className = 'seller-photos-list';
  const status = document.createElement('div');
  status.className = 'seller-row-status';
  status.setAttribute('role', 'status');
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.multiple = true;
  fileInput.hidden = true;
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'seller-row-action-btn seller-photos-add';
  addBtn.textContent = 'Add photos';
  addBtn.addEventListener('click', () => fileInput.click());
  panel.append(list, addBtn, fileInput, status);

  let photos = [];
  const say = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle('error', isError);
  };

  function render() {
    list.replaceChildren();
    addBtn.disabled = photos.length >= PHOTO_MAX_COUNT;
    photos.forEach((photo, index) => {
      const cell = document.createElement('div');
      cell.className = 'seller-photo';
      const img = document.createElement('img');
      img.src = photo.imageUrl;
      img.alt = `Photo ${index + 1} of ${template.name}`;
      img.loading = 'lazy';
      const controls = document.createElement('div');
      controls.className = 'seller-photo-controls';
      const mk = (label, aria, onClick, disabled) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'seller-row-action-btn';
        b.textContent = label;
        b.setAttribute('aria-label', aria);
        b.disabled = disabled;
        b.addEventListener('click', onClick);
        return b;
      };
      controls.append(
        mk('◀', `Move photo ${index + 1} earlier`, () => move(index, -1), index === 0),
        mk('▶', `Move photo ${index + 1} later`, () => move(index, 1), index === photos.length - 1),
        mk('Remove', `Remove photo ${index + 1}`, () => remove(photo), false),
      );
      cell.append(img, controls);
      list.appendChild(cell);
    });
  }

  async function move(index, delta) {
    const order = movedOrder(photos.map((p) => p.photoId), index, delta);
    const before = photos;
    photos = order.map((id) => before.find((p) => p.photoId === id));
    render();
    try {
      await reorderProductPhotos(template.templateId, order);
    } catch (err) {
      photos = before;
      render();
      say(err.message, true);
    }
  }

  async function remove(photo) {
    say('');
    try {
      await removeProductPhoto(template.templateId, photo.photoId);
      photos = photos.filter((p) => p.photoId !== photo.photoId);
      render();
    } catch (err) {
      say(err.message, true);
    }
  }

  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    say('');
    addBtn.disabled = true;
    for (const file of files) {
      if (photos.length >= PHOTO_MAX_COUNT) {
        say(`A product can have at most ${PHOTO_MAX_COUNT} photos. Remove one to add another.`, true);
        break;
      }
      try {
        photos.push(await addProductPhoto(template.templateId, await shrinkToJpegDataUrl(file)));
        render();
      } catch (err) {
        say(err.name === 'InvalidStateError' ? `${file.name} is not a picture this browser can open.` : err.message, true);
      }
    }
    render();
  });

  fetchProductPhotos(template.templateId)
    .then((rows) => { photos = rows; render(); })
    .catch((err) => say(err.message, true));
  return panel;
}
