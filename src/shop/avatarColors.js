// The colours of the default body and of an assistant's shirt, in one place: the near body (src/shop/avatar.js), the assistant's shirt
// (src/shop/assistantAvatar.js) and the far figure (src/shop/farPeople.js) all read them, so a person does not change colour as the
// near ring takes over from the far one (#5782; "A change of version is never something a person can see"). Pure: no scene here.
export const AVATAR_BODY_COLOR = 0x5b8dc9; // the default body's clothes
export const AVATAR_SKIN_COLOR = 0xe8c9a0;
export const AVATAR_HAIR_COLOR = 0x4a3626;
export const ASSISTANT_SHIRT_COLOR = 0xf4f1ea;
export const ASSISTANT_PATCH_COLOR = 0x3f8f5a;
// Someone wearing an avatar of their own is not blue, and from far off their own model is not drawn yet: a plain stone grey stands for
// "a person, dressed their own way" until their avatar's far version is drawn there.
export const FAR_OWN_AVATAR_CLOTH_COLOR = 0x8f8a80;
