import { describe, it, expect } from 'vitest';
import menu from './menu.js?raw';

// #5010: every per-person button in the Friends leaf names the person to a screen reader.
describe('friend row button names', () => {
  it('names each of the nine buttons after its person', () => {
    for (const [btn, who] of [['acceptBtn', 'friendship.otherLabel'], ['declineBtn', 'friendship.otherLabel'], ['cancelBtn', 'friendship.otherLabel'],
      ['removeBtn', 'friendship.otherLabel'], ['blockBtn', 'friendship.otherLabel'], ['unblockBtn', 'block.username'],
      ['messageBtn', 'friendship.otherLabel'], ['leaveVoiceBtn', 'friendship.otherLabel'], ['joinVoiceBtn', 'friendship.otherLabel']]) {
      expect(menu).toContain(`nameFor(${btn}, ${who});`);
    }
  });
  it('keeps the visible word and adds the name after it', () => {
    expect(menu).toContain("button.setAttribute('aria-label', `${button.textContent} ${who}`)");
  });
});
