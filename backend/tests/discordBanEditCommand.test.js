'use strict';

const { banEditFromOptions, banEditReply } = require('../src/services/discordBanEditCommand');

const NOW = Date.parse('2026-12-08T00:00:00Z');
const none = { reason: null, category: null, minutes: null, permanent: null };

describe('/moderate edit-ban options', () => {
  test('minutes become an end time counted from now', () => {
    expect(banEditFromOptions({ ...none, minutes: 90 }, NOW)).toEqual({ bannedUntil: new Date('2026-12-08T01:30:00Z') });
  });

  test('permanent clears the end time', () => {
    expect(banEditFromOptions({ ...none, permanent: true }, NOW)).toEqual({ bannedUntil: null });
  });

  test('reason and category change without touching the length', () => {
    expect(banEditFromOptions({ ...none, reason: '  reworded  ', category: 'Spam' }, NOW))
      .toEqual({ reasonText: 'reworded', category: 'Spam' });
  });

  test('minutes together with permanent is refused, as is an edit with nothing in it', () => {
    expect(banEditFromOptions({ ...none, minutes: 5, permanent: true }, NOW)).toBe('Choose either minutes or permanent, not both.');
    expect(banEditFromOptions(none, NOW)).toBe('Give a new reason, category, minutes or permanent.');
    expect(banEditFromOptions({ ...none, reason: '   ', permanent: false }, NOW)).toBe('Give a new reason, category, minutes or permanent.');
  });

  test('the reply states the new end and passes warnings on', () => {
    expect(banEditReply({ category: 'Spam', bannedUntil: null, warnings: [] })).toBe('Ban updated: Spam, is permanent.');
    expect(banEditReply({
      category: 'Harassment', bannedUntil: new Date('2026-12-20T00:00:00Z'),
      warnings: ['Another active ban keeps this user banned permanently'],
    })).toBe('Ban updated: Harassment, ends 2026-12-20T00:00:00.000Z. Another active ban keeps this user banned permanently.');
  });
});
