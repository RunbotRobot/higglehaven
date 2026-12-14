import { describe, it, expect } from 'vitest';
import { deleteConfirmationMessage } from './deleteMessage.js';

describe('deleteConfirmationMessage (#5265)', () => {
  it('asks the plain question when nothing is placed or the counts are unknown', () => {
    expect(deleteConfirmationMessage('Door', { landlets: 0, yourLandlets: 0 })).toBe('Delete "Door"? This can\'t be undone.');
    expect(deleteConfirmationMessage('Door', null)).toBe('Delete "Door"? This can\'t be undone.');
  });
  it('says how many lándlets hold it and how many are the seller\'s own, before asking', () => {
    expect(deleteConfirmationMessage('Door', { landlets: 2, yourLandlets: 1 })).toBe(
      'Delete "Door"? It is placed on 2 lándlets (1 of them yours). Deleting it takes it off them. Their builders will be told. This can\'t be undone.',
    );
    expect(deleteConfirmationMessage('Door', { landlets: 1, yourLandlets: 0 })).toContain('placed on 1 lándlet. Deleting it takes it off that lándlet.');
    expect(deleteConfirmationMessage('Door', { landlets: 1, yourLandlets: 1 })).toContain('(yours)');
    expect(deleteConfirmationMessage('Door', { landlets: 3, yourLandlets: 3 })).toContain('It stays listed under your Removed products.');
  });
});
