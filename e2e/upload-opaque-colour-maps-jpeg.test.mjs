// #4813: textures are 83 to 93% of a textured model's bytes and the upload optimiser wrote every one as PNG. An opaque
// colour map, and an opaque occlusion/roughness/metalness map, are now re-encoded as JPEG; a colour map with any transparent
// pixel, and a normal map, stay PNG.
// Builds a tiny GLB by hand in Node (three meshes, five images), runs it through window.__optimizeModelFileForTests
// (src/modelOptimizer.js), and reads which image type each material's textures came out as.
import zlib from 'node:zlib';
import { launchPage, finish } from './helpers.mjs';

function png(width, height, withAlpha, transparentPixel) {
  const channels = withAlpha ? 4 : 3;
  const raw = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * channels + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const o = row + 1 + x * channels;
      raw[o] = (x * 4) % 256;
      raw[o + 1] = (y * 4) % 256;
      raw[o + 2] = ((x + y) * 2) % 256;
      if (withAlpha) raw[o + 3] = transparentPixel && x === 3 && y === 5 ? 0 : 255;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = withAlpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function glb(json, bin) {
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const jsonChunk = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const binChunk = pad(bin, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(jsonChunk.length, 0); c1.writeUInt32LE(0x4e4f534a, 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(binChunk.length, 0); c2.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, c1, jsonChunk, c2, binChunk]);
}

// One triangle's positions (36 bytes) and uvs (24 bytes), shared by every mesh; then the four PNGs.
const positions = Buffer.alloc(36);
[0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => positions.writeFloatLE(v, i * 4));
const uvs = Buffer.alloc(24);
[0, 0, 1, 0, 0, 1].forEach((v, i) => uvs.writeFloatLE(v, i * 4));
const images = [png(64, 64, false), png(64, 64, true, true), png(64, 64, false), png(64, 64, false), png(64, 64, false)];
const parts = [positions, uvs, ...images.map((b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]))];
const offsets = [];
let at = 0;
for (const p of parts) { offsets.push(at); at += p.length; }
const bin = Buffer.concat(parts);
const json = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0, 1, 2] }],
  nodes: [{ mesh: 0 }, { mesh: 1 }, { mesh: 2 }],
  meshes: [0, 1, 2].map((m) => ({ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: m }] })),
  materials: [
    { name: 'opaque', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
    { name: 'alpha', pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
    { name: 'colourAndNormal', pbrMetallicRoughness: { baseColorTexture: { index: 2 }, metallicRoughnessTexture: { index: 4 } }, normalTexture: { index: 3 } },
  ],
  textures: [0, 1, 2, 3, 4].map((source) => ({ source })),
  images: [0, 1, 2, 3, 4].map((i) => ({ bufferView: 2 + i, mimeType: 'image/png' })),
  accessors: [
    { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
    { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
  ],
  bufferViews: [
    { buffer: 0, byteOffset: offsets[0], byteLength: 36 },
    { buffer: 0, byteOffset: offsets[1], byteLength: 24 },
    ...images.map((b, i) => ({ buffer: 0, byteOffset: offsets[2 + i], byteLength: b.length })),
  ],
  buffers: [{ byteLength: bin.length }],
};
const original = glb(json, bin);

const { browser, page, errors } = await launchPage();
const resultBase64 = await page.evaluate(async (base64) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const file = new File([bytes], 'colour-maps.glb', { type: 'model/gltf-binary' });
  const optimized = await window.__optimizeModelFileForTests(file, () => {});
  const out = new Uint8Array(await optimized.blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < out.length; i += 0x8000) text += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return btoa(text);
}, original.toString('base64'));

const out = Buffer.from(resultBase64, 'base64');
const jsonLength = out.readUInt32LE(12);
const outJson = JSON.parse(out.subarray(20, 20 + jsonLength).toString('utf8'));
const typeOf = (textureIndex) => outJson.images[outJson.textures[textureIndex].source].mimeType;
const byName = Object.fromEntries(outJson.materials.map((m) => [m.name, m]));
const opaqueType = typeOf(byName.opaque.pbrMetallicRoughness.baseColorTexture.index);
const alphaType = typeOf(byName.alpha.pbrMetallicRoughness.baseColorTexture.index);
const colourType = typeOf(byName.colourAndNormal.pbrMetallicRoughness.baseColorTexture.index);
const normalType = typeOf(byName.colourAndNormal.normalTexture.index);
const packedType = typeOf(byName.colourAndNormal.pbrMetallicRoughness.metallicRoughnessTexture.index);
console.log('output image types (opaque colour, colour with a transparent pixel, colour beside a normal map, the normal map, the roughness/metalness map):', opaqueType, alphaType, colourType, normalType, packedType);

await finish(browser, {
  pass: opaqueType === 'image/jpeg' && alphaType === 'image/png' && colourType === 'image/jpeg' && normalType === 'image/png' && packedType === 'image/jpeg' && errors.length === 0,
  label: 'The upload optimiser writes opaque colour and roughness/metalness maps as JPEG and keeps alpha and normal maps as PNG (#4813)',
  errors,
});
