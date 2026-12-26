// #3447 (part of #3444): the pure rules behind the assistant chat panel
// (src/shop/assistantChat.js), kept apart so they can be unit tested without a
// DOM. Nothing here knows a limit: every number (how long a reply may take, how
// many messages a shopper may send) arrives in the server's reply.

// Merges polled messages into what the panel already shows, by the server's
// `seq`, so a message that arrives twice (a poll racing a send) shows once.
export function mergeMessages(existing, incoming) {
  const bySeq = new Map(existing.map((message) => [message.seq, message]));
  for (const message of incoming) bySeq.set(message.seq, message);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

// #3624: the rows of the thread above the live conversation, in order: the
// server's earlier history, without the left question being shown separately
// (its own rows carry its status and the line under it). Each row is
// { sender, name, text }; `name` is the assistant who wrote it, if known.
export function threadRows(history, question, fallbackName) {
  return (history || [])
    .filter((item) => !(question && item.questionId && item.questionId === question.questionId))
    .map((item) => ({
      sender: item.sender,
      name: item.sender === 'shopper' ? 'You' : (item.authorName || fallbackName || 'An assistant'),
      text: item.text,
    }));
}

// Where the latest question stands: 'none' when the assistant has answered it
// (or nothing was asked), 'reading' while the assistant has it, 'slow' once it
// has waited `replyWaitSeconds` with no reply.
export function replyState({ messages, nowMs, replyWaitSeconds }) {
  const last = messages[messages.length - 1];
  if (!last || last.sender !== 'shopper') return 'none';
  const waitedMs = nowMs - Date.parse(last.createdAt);
  return waitedMs >= replyWaitSeconds * 1000 ? 'slow' : 'reading';
}

// #3532: how often the open panel asks the server for news. While the shopper is
// waiting for a reply (their message is the last one) a reply is what the next
// poll could bring, so it asks every second; otherwise every two seconds. This
// only runs while a conversation is open and ends with it, so it costs nothing
// at rest.
export const WAITING_POLL_MS = 1000;
export const IDLE_POLL_MS = 2000;
export function chatPollIntervalMs(messages) {
  const last = messages[messages.length - 1];
  return last && last.sender === 'shopper' ? WAITING_POLL_MS : IDLE_POLL_MS;
}

// What the panel says when a conversation is over, in a shopper's words.
export function endedNotice({ endedBy }, name) {
  if (endedBy === 'assistant') return `${name} ended the conversation.`;
  if (endedBy === 'timeout') return 'This conversation timed out because nobody wrote for a while.';
  return 'This conversation has ended.';
}

// #3448: shown when a conversation was passed from one assistant to another, so
// the shopper knows who they are talking to now and that nothing has to be
// repeated. Null when it was never handed over.
export function handoverNotice(conversation) {
  const handedOver = conversation?.handedOver;
  const to = conversation?.assistant?.name;
  if (!handedOver || !to) return null;
  return handedOver.fromName
    ? `${handedOver.fromName} passed your conversation to ${to}, who can see everything you wrote.`
    : `Your conversation was passed to ${to}, who can see everything you wrote.`;
}

export function readingNotice(name) {
  return `${name} is reading your message…`;
}

export function slowNotice(name) {
  return `${name} hasn't answered yet and may be busy. You can keep waiting, or close this and try again later.`;
}

export function offShiftNotice(name) {
  return `${name} isn't on shift right now.`;
}

// The one line shown at the start of a fresh conversation: it says she is an
// assistant (nothing is drawn above her any more, #5780) and what that means.
export function disclosureText(name) {
  return `${name} is an AI assistant. It can help with questions about the world. For anything about money, an order, or an account, it will tell you what happens next and pass it to the team.`;
}

// #3448: when the assistant a shopper asked is busy or off shift, the server
// names one who is free (error body `freeAssistant`). Returns who to offer, or
// null when it named nobody or sent something unusable.
export function freeAssistantOffer(body) {
  const free = body && body.freeAssistant;
  if (!free || typeof free.userId !== 'string' || !free.userId) return null;
  if (typeof free.name !== 'string' || !free.name) return null;
  return { userId: free.userId, name: free.name };
}

export function offerLabel(name) {
  return `${name} is free. Talk to ${name} instead`;
}

// #3448: when no assistant is free, a shopper can leave the question instead.
// The server's refusal says which case it was (busy, or off shift); anything
// else (a block, the adult-only gate, a rate limit) is not a reason to offer it.
export function canLeaveQuestion(body) {
  return Boolean(body) && (body.assistantBusy === true || body.assistantOnShift === false);
}

export const leaveLabel = 'Leave my question for the assistants';
export const withdrawLabel = 'Take my question back';

const isInLine = (question) => question.status === 'waiting' || question.status === 'claimed';
export const questionInLine = isInLine;

// What the panel says about a left question, in a shopper's words. Every number
// (the place in line, how many days it is kept, how many assistants are on the
// floor) arrives in the server's reply; nothing is a second copy of a limit.
// #3733: the waiting notice no longer says how long questions are kept (the
// owner: superfluous); the run-out notice still says it, since that explains
// what happened to the person's question.
export function questionNotice(question, { keptDays, assistantsOnShift }) {
  if (question.status === 'expired') {
    return `Nobody answered your question within ${keptDays} days. You can ask again.`;
  }
  if (!isInLine(question)) return '';
  const place = question.status === 'claimed'
    ? 'An assistant is reading your question.'
    : `You're number ${question.position} in line.`;
  const floor = assistantsOnShift === 0 ? ' No assistant is on the floor right now, so this may take a while.' : '';
  return `${place}${floor} You can close this and your place is kept: you'll get a notification when it's answered.`;
}

// #3529: the minimised panel's pill. `unread` is whether a reply has come in
// since it was minimised.
export function pillLabel(name, unread) {
  const who = name || 'Assistants';
  return unread ? `${who} replied` : who;
}

// #3529: whether `after` holds an assistant message that `before` did not, so a
// reply that arrives while the panel is minimised can light up the pill.
export function hasNewAssistantMessage(before, after) {
  const seen = new Set(before.map((message) => message.seq));
  return after.some((message) => message.sender === 'assistant' && !seen.has(message.seq));
}

// #3612: whose name the window and the pill carry. The assistant attached to the
// panel, else whoever answered a left question (a question has no assistant
// attached, but its answer names one), else nobody: then the general word is
// shown, and without the "assistant" badge beside it (a badge repeating the
// word read as two labels).
export function assistantTitle({ assistant, question, history }) {
  // #3624: an answered question moves into the thread, so the latest assistant
  // who wrote there names the window when nobody is attached.
  const lastWriter = [...(history || [])].reverse().find((item) => item.sender === 'assistant' && item.authorName)?.authorName;
  const name = assistant?.name || question?.answer?.assistantName || lastWriter || null;
  return { name, text: name || 'Assistants', showBadge: Boolean(name) };
}

// #3608: how much of the bottom of the layout viewport an on-screen keyboard
// covers. Android Chrome (default) and iOS Safari shrink only the *visual*
// viewport when the keyboard opens, so a fixed, bottom-anchored panel has to be
// lifted by this much to stay in view; a browser that shrinks the layout
// viewport instead (interactive-widget=resizes-content) gives 0. Never negative,
// and 0 for anything that is not a number, so a missing visualViewport is
// harmless.
export function keyboardInset({ innerHeight, visualHeight, visualOffsetTop }) {
  const inset = innerHeight - visualOffsetTop - visualHeight;
  return Number.isFinite(inset) && inset > 0 ? Math.round(inset) : 0;
}

// #3636 part 2: how close (in metres) counts as "she is right here": no walk offered.
export const STANDING_NEAR_M = 30;

// The quiet line in the assistant window while she is on shift: where she stands.
// "lándlet" is the person-facing word; the id is the same one the account menu
// shows for the place you stand on.
export function standingText(entry) {
  if (!entry || !entry.name || !entry.landletId) return null;
  return `${entry.name} is standing on lándlet ${entry.landletId}.`;
}

// Offer the walk only when the shopper is not already near her, and only from
// somewhere the distance means something (the Shop world).
export function shouldOfferWalk({ entry, distanceM }) {
  if (!entry) return false;
  if (!Number.isFinite(distanceM)) return false;
  return distanceM > STANDING_NEAR_M;
}

// The standing-list entry for the assistant the window is about: by account id
// when the window knows it, otherwise (a question left from Settings, no
// assistant attached) none.
export function standingFor(list, assistant) {
  if (!assistant || !Array.isArray(list)) return null;
  return list.find((item) => item.userId === assistant.userId) || null;
}
