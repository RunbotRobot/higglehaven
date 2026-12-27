// #5767: which surfaces the world gives its sky to reflect. One rule, read by the world (src/world/productEnvironment.js) and by
// the maker of a model's cheaper versions (src/modelTiers.js), so a far version is lit exactly when its full model is. Duck-typed
// and free of three.js so both can import it.
//
// A surface needs something to reflect when it is metal: a scalar metalness above a little, or a metalness map with a factor above
// zero (the map says where). A far version made from such a model carries SKY_LIT_KEY in its material's userData, which a model file
// keeps (glTF `extras`), because its own numbers may not say so: a model whose map marks only a small part as metal has a far
// version whose one metalness, the mean, is close to nothing, and yet the whole of the full model's material is lit.
export const METAL_THRESHOLD = 0.3;
export const SKY_LIT_KEY = 'skyLit';

export function reflectsSky(material) {
  if (!material) return false;
  if (material.userData && material.userData[SKY_LIT_KEY]) return true;
  return material.metalnessMap ? material.metalness > 0 : material.metalness > METAL_THRESHOLD;
}
