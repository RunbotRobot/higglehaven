// #4794 (found by the #4753 walk): where a friend is (#5957: their avatar, not a lándlet), in the words Nearby already uses for a product ("9 m, ahead
// and to the left"), from where the person is and which way they face. The Friends row used to print a raw (x, y) in
// metres from the world's centre, which nobody can use because nothing tells them their own position. Pure, so it is
// unit-tested; src/account/menu.js reads the camera and calls it.
import { directionWords } from '../shop/nearbyProducts.js';

// How far, in words a row can carry: "Here" under a metre, whole metres under a kilometre, then one decimal of km.
export function farDistanceWords(metres) {
  if (!Number.isFinite(metres)) return '';
  if (metres < 1) return 'Here';
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(1)} km`;
}

// `me` and `target` are world points ({x, y}); `forward` is the horizontal way the camera faces ({x, y}) or null. Returns
// "340 m, ahead and to the left", "Here" when standing on it, or '' when a point is not a real number.
export function friendWhereWords(me, forward, target) {
  if (!me || !target) return '';
  const dx = target.x - me.x;
  const dy = target.y - me.y;
  const distance = farDistanceWords(Math.hypot(dx, dy));
  if (!distance) return '';
  if (distance === 'Here' || !forward) return distance;
  const direction = directionWords(forward, { x: dx, y: dy });
  return direction ? `${distance}, ${direction}` : distance;
}
