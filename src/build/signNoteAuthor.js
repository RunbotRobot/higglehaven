// #5025 (slice 2): the author line of a note in a sign's list. A note written before notes recorded their author has no account
// behind it (`userId` null); the list says so rather than show a bare name that could be anyone's. Delete is offered either way.
export function signNoteAuthorText(post) {
  return post?.userId ? post.authorLabel : `${post?.authorLabel ?? ''} (no account on record)`.trim();
}
