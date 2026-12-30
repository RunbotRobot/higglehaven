// #6047: someone standing at a sign sees a note another person writes there, without a request anywhere else. A sign's notes are read
// once, when it comes into the scene (registerShopSign); the person who writes sees it at once, but anyone else standing beside it saw
// nothing until the lándlet next loaded. Only the sign a person is close enough to use is read again, every SIGN_REFRESH_MS, and only
// while the page is in view: about six requests a minute while standing at a sign, none anywhere else. The decisions are here, pure,
// so they are tested on their own; worldSprites.js does the fetching.
export const SIGN_REFRESH_MS = 10000;

// What a sign's notes say, as one string: the id and text of each note, in order.
export function postsKey(posts) {
  return JSON.stringify((posts ?? []).map((post) => [post.postId, post.text]));
}

// Is it time to read this sign again? Not while the page is hidden, nor while a read is still out, nor sooner than SIGN_REFRESH_MS
// after the last one.
export function refreshDue({ nowMs, lastAtMs, inFlight, hidden }) {
  if (hidden || inFlight) return false;
  return lastAtMs === null || nowMs - lastAtMs >= SIGN_REFRESH_MS;
}

// Should the notes just read replace what the sign holds? Only when they differ, and only when the person has not written, edited
// or removed a note of their own since the read began (sign.posts then no longer matches what it held when the read was asked for:
// the local change is newer than the answer, and the next read will carry it).
export function shouldApplyRefresh(keyAtRequest, currentPosts, incomingPosts) {
  const current = postsKey(currentPosts);
  return current === keyAtRequest && postsKey(incomingPosts) !== current;
}
