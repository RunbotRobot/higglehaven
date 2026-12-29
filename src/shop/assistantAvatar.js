// #3445 (part of #3444): the look of a fleet assistant in the Shop world: the
// collared "higglehaven" shirt (docs/SPEC.md §6, "Runbot's role"). It hangs off
// the avatar's stable outer group, so a body swap never loses it.
// #5780 (owner: "I don't want a label above Juniper. We should be able to tell
// she's an assistant by her avatar"): no tag is drawn above her any more, and
// nothing else stands in for it ("A person's state is shown by the avatar
// itself"). Her name, the word "assistant" and the way to talk to her are what
// a tap on her shows. Her avatar is whatever her account has equipped (the
// presence poll carries it like anyone's), so it can be changed with no code.
//
// No shirt asset existed, so this is the simplest one that reads at phone
// size: a cream shirt a little wider than the torso, a collar ring at the
// neck, and a green "h" chest patch in the brand colour.
import * as THREE from 'three';
import {
  SHOP_AVATAR_LEG_LENGTH_M, SHOP_AVATAR_TORSO_LENGTH_M, SHOP_AVATAR_TORSO_RADIUS_M,
  SHOP_AVATAR_HEAD_RADIUS_M,
} from '../main.js';
import { assistantBusyFrom, assistantNameFrom } from './assistantLabel.js';
import { ASSISTANT_SHIRT_COLOR, ASSISTANT_PATCH_COLOR } from './avatarColors.js'; // #5782: the far figure of an assistant wears the same shirt

const SHIRT_COLOR = ASSISTANT_SHIRT_COLOR;
const PATCH_COLOR = ASSISTANT_PATCH_COLOR;
// #3556: the top of the default avatar's head, for anything that hangs above it (the speech cue).
export const AVATAR_HEAD_TOP_Z_M = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_TORSO_RADIUS_M * 2
  + SHOP_AVATAR_HEAD_RADIUS_M * 2;

function createAssistantShirt() {
  const group = new THREE.Group();
  group.name = 'assistant-shirt';
  const shirtMaterial = new THREE.MeshStandardMaterial({ color: SHIRT_COLOR });
  const torsoCenterZ = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M / 2 + SHOP_AVATAR_TORSO_RADIUS_M;
  const shirt = new THREE.Mesh(
    new THREE.CapsuleGeometry(SHOP_AVATAR_TORSO_RADIUS_M * 1.12, SHOP_AVATAR_TORSO_LENGTH_M * 0.9, 4, 12),
    shirtMaterial,
  );
  shirt.rotation.x = Math.PI / 2; // stand the capsule's local-Y axis up along Z, as the body's torso does
  shirt.position.z = torsoCenterZ;
  group.add(shirt);

  const neckZ = SHOP_AVATAR_LEG_LENGTH_M + SHOP_AVATAR_TORSO_LENGTH_M + SHOP_AVATAR_TORSO_RADIUS_M * 1.85;
  const collar = new THREE.Mesh(new THREE.TorusGeometry(SHOP_AVATAR_TORSO_RADIUS_M * 0.9, 0.035, 8, 20), shirtMaterial);
  collar.position.z = neckZ; // a torus lies in the XY plane, which is horizontal here
  group.add(collar);

  // The avatar's front is +Y (see createShopAvatar's face comment).
  const patch = new THREE.Mesh(
    new THREE.CircleGeometry(SHOP_AVATAR_TORSO_RADIUS_M * 0.32, 14),
    new THREE.MeshBasicMaterial({ color: PATCH_COLOR, side: THREE.DoubleSide }),
  );
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(SHOP_AVATAR_TORSO_RADIUS_M * 0.4, SHOP_AVATAR_TORSO_RADIUS_M * 1.13, torsoCenterZ + SHOP_AVATAR_TORSO_LENGTH_M * 0.2);
  group.add(patch);
  return group;
}

function removeLook(entry) {
  for (const key of ['assistantShirt']) {
    const part = entry[key];
    if (!part) continue;
    entry.group.remove(part);
    part.traverse((child) => {
      child.geometry?.dispose();
      if (child.material) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
    entry[key] = null;
  }
  entry.assistantName = null;
}

// Brings an other-avatar entry in line with what the latest poll said about it:
// dresses it as an assistant (or re-names it), or takes the look off. Whether she
// is helping someone is kept on the entry for the window and the voice roster; it
// changes nothing that is drawn.
export function applyAssistantLook(entry, rawAssistant) {
  const name = assistantNameFrom(rawAssistant);
  const busy = assistantBusyFrom(rawAssistant);
  if (name) entry.assistantBusy = busy;
  if (name === (entry.assistantName ?? null)) return;
  removeLook(entry);
  if (!name) return;
  entry.assistantName = name;
  entry.assistantShirt = createAssistantShirt();
  entry.group.add(entry.assistantShirt);
}
