// #5656: with the server answering every call with a failure (what D1 does once its daily allowance is spent),
// Shop kept drawing what it had and said nothing: products, people and orbs just stopped arriving. After the
// world's calls have failed for a few seconds in a row, one plain line at the head says higglehaven is having
// trouble and what is on screen may be out of date; it goes by itself the moment a call succeeds. Never a
// provider's words, and never on a timer alone: a refusal stays until it is no longer true (#3303).
import { sayAtHead, clearSaying } from '../ui/headSaying.js';
import { onApiOutcome } from '../api.js';

export const SERVER_TROUBLE_KEY = 'server-trouble';
export const SERVER_TROUBLE_AFTER_MS = 5000;
export const SERVER_TROUBLE_MESSAGE = 'higglehaven is having trouble right now, so what you see may be out of date. It will fix itself when higglehaven is back.';

export function createServerTroubleTracker({ say, clear, now = () => performance.now() }) {
  let failingSince = null;
  let showing = false;
  return function note(status) {
    if (status >= 500) {
      if (failingSince === null) failingSince = now();
      if (!showing && now() - failingSince >= SERVER_TROUBLE_AFTER_MS) {
        showing = true;
        say();
      }
      return;
    }
    // Any other real answer (200, 304, 401, 403, 404, 429) proves the server is working again.
    failingSince = null;
    if (showing) {
      showing = false;
      clear();
    }
  };
}

let installed = false;
export function installServerTrouble() {
  if (installed) return;
  installed = true;
  onApiOutcome(createServerTroubleTracker({
    say: () => sayAtHead(SERVER_TROUBLE_KEY, { word: 'Trouble', title: 'higglehaven is having trouble', message: SERVER_TROUBLE_MESSAGE }),
    clear: () => clearSaying(SERVER_TROUBLE_KEY),
  }));
}
