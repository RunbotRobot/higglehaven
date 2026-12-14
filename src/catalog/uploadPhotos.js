// #5286: the photos a seller chooses while adding a product. They are held here (as the pictures themselves) until the product exists,
// then each is shrunk and sent with addProductPhoto. Views taken from a seller's video start in the list; the seller can remove any and add their own.
import { PHOTO_MAX_COUNT, shrinkToJpegDataUrl } from '../sell/productPhotos.js';
import { addProductPhoto } from '../api.js';

export function mountUploadPhotos(listEl, addBtn, fileInput) {
  let items = []; // { blob, url }
  const render = () => {
    listEl.replaceChildren();
    addBtn.disabled = items.length >= PHOTO_MAX_COUNT;
    items.forEach((item, index) => {
      const cell = document.createElement('div');
      cell.className = 'seller-photo';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = `Photo ${index + 1}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'seller-row-action-btn';
      rm.textContent = 'Remove';
      rm.setAttribute('aria-label', `Remove photo ${index + 1}`);
      rm.addEventListener('click', () => {
        URL.revokeObjectURL(item.url);
        items = items.filter((x) => x !== item);
        render();
      });
      cell.append(img, rm);
      listEl.appendChild(cell);
    });
  };
  const add = (blobs) => {
    for (const blob of blobs) {
      if (items.length >= PHOTO_MAX_COUNT) break;
      items.push({ blob, url: URL.createObjectURL(blob) });
    }
    render();
  };
  addBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    add(Array.from(fileInput.files || []));
    fileInput.value = '';
  });
  render();
  return {
    add,
    count: () => items.length,
    clear() {
      items.forEach((i) => URL.revokeObjectURL(i.url));
      items = [];
      render();
    },
    // Takes the chosen photos out of the list (the wizard is about to be reset) and returns a function that sends them to the
    // new product, resolving to how many could not be kept (the product itself is already made).
    detach() {
      const taken = items.map((i) => i.blob);
      items.forEach((i) => URL.revokeObjectURL(i.url));
      items = [];
      render();
      return async (templateId) => {
        let failed = 0;
        for (const blob of taken) {
          try {
            await addProductPhoto(templateId, await shrinkToJpegDataUrl(blob));
          } catch (err) {
            console.warn('Could not keep a product photo:', err);
            failed += 1;
          }
        }
        return failed;
      };
    },
  };
}
