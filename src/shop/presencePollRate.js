// How often the Shop asks who is near (#5500, #5659). Its own file so the rule can be tested without the scene.
//
// One request a second while someone is near. With nobody in the last answer and nobody still drawn, one in four seconds: a person
// standing alone was the largest steady source of requests (measured live, #5654), and whoever arrives is still drawn within one slow
// tick. Never slowly while landing: where the avatar comes down is chosen from who is standing there (#2044) on the tick it lands,
// two seconds after the landing starts, so a landing is asked about at the usual rate from its first frame.
export const SHOP_PRESENCE_POLL_INTERVAL_MS = 1000;
export const SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS = 4000; // #5654: not under the standing heartbeat (4 s in presenceAndContent.js), or a poll would fire between two reports that already ask

export function presencePollIntervalMs({ quietArea, flightState }) {
  return quietArea && flightState !== 'landing' ? SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS : SHOP_PRESENCE_POLL_INTERVAL_MS;
}

// #5676: while the area is quiet, the report of where the person stands asks who is near as well, and no poll of its own is
// sent: one request where there were two, for as long as the answer is nobody. The first answer that names someone ends it (the
// area is no longer quiet), and a landing never relies on it, for the reason above. Before the lándlets load there is no area to
// ask about.
export function reportAsksWhoIsNear({ quietArea, flightState, areaId }) {
  return !!quietArea && !!areaId && flightState !== 'landing';
}

// How often the Shop asks which orbs in view are gone (#4387, #5672). An orb someone else collects pops for an onlooker within a
// few seconds, so with someone near it is asked every four. With nobody near, the only person who could collect one in view is
// far off, and the pop may trail by ten seconds: fifteen requests a minute become six (#5654). The server reports an orb as just
// collected for fifteen seconds (COLLECTED_ORB_REPORT_WINDOW_MS in worker/lib/credit-orbs.js), so the slow rate must stay under
// that. The whole list, for an orb that is gone for any other reason or has newly appeared, is asked for once a minute either way.
export const CREDIT_ORB_REFRESH_INTERVAL_MS = 4000;
export const CREDIT_ORB_QUIET_REFRESH_INTERVAL_MS = 10000;
export const CREDIT_ORB_FULL_REFRESH_INTERVAL_MS = 60000;

export function creditOrbRefreshIntervalMs({ quietArea }) {
  return quietArea ? CREDIT_ORB_QUIET_REFRESH_INTERVAL_MS : CREDIT_ORB_REFRESH_INTERVAL_MS;
}
