// How often the Shop asks who is near (#5500, #5659). Its own file so the rule can be tested without the scene.
//
// One request a second while someone is near. With nobody in the last answer and nobody still drawn, one in three seconds: a person
// standing alone was the largest steady source of requests (measured live, #5654), and whoever arrives is still drawn within one slow
// tick. Never slowly while landing: where the avatar comes down is chosen from who is standing there (#2044) on the tick it lands,
// two seconds after the landing starts, so a landing is asked about at the usual rate from its first frame.
export const SHOP_PRESENCE_POLL_INTERVAL_MS = 1000;
export const SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS = 3000;

export function presencePollIntervalMs({ quietArea, flightState }) {
  return quietArea && flightState !== 'landing' ? SHOP_PRESENCE_QUIET_POLL_INTERVAL_MS : SHOP_PRESENCE_POLL_INTERVAL_MS;
}
