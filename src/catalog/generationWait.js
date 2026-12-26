// #5269 leaf 1: what a seller sees while a model is being made from their video. Everything here comes from a real state: the
// job's own start time, the stage the server reports, and the provider's own percentage when it sends one. No timer-driven bar.

const STAGE_TEXT = {
  sending: 'Uploading your video…',
  waiting: 'Waiting in line…',
  making: 'Making your model…',
  saving: 'Saving your model…',
  // #5758: the avatar's own steps, after the model
  checking: 'Checking the picture can become a person…',
  rigging: 'Giving your avatar a skeleton…',
  clips: 'Teaching it to stand and walk…',
  storing: 'Saving your avatar…',
};

export function stageText(stage) {
  return STAGE_TEXT[stage] ?? STAGE_TEXT.making;
}

// "m:ss", never negative (a device clock a little behind the server's reads 0:00, not -0:02).
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// The bar never moves backward: a lower number than the last one shown is ignored. A missing or non-numeric value leaves it as it was.
export function nextProgress(shown, reported) {
  if (typeof reported !== 'number' || !Number.isFinite(reported)) return shown;
  const clamped = Math.max(0, Math.min(100, reported));
  return shown === null || clamped > shown ? clamped : shown;
}
