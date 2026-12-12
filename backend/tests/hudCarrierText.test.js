'use strict';

/**
 * HUD carrier values: clipped feedback and names are URL-encoded without ever splitting a
 * surrogate pair, so an emoji at the clip point (or a lone surrogate) cannot throw URIError.
 */

const { encodeHudCarrierText } = require('../src/services/relay/relayCosmetics');

describe('encodeHudCarrierText', () => {
  test('encodes and clips plain text', () => {
    expect(encodeHudCarrierText('a;b=c', 10)).toBe('a%3Bb%3Dc');
    expect(encodeHudCarrierText('abcdef', 3)).toBe('abc');
  });

  test('never splits an emoji at the clip point', () => {
    const text = `Unknown guild command "${'\u{1F600}'.repeat(100)}"`;
    expect(() => encodeHudCarrierText(text, 180)).not.toThrow();
    const decoded = decodeURIComponent(encodeHudCarrierText(text, 180));
    expect(decoded.length).toBeLessThanOrEqual(180);
    expect(decoded.endsWith('\u{1F600}')).toBe(true);
    // 'ab' + emoji: a clip at 3 would leave a lone high surrogate; it is dropped instead.
    expect(decodeURIComponent(encodeHudCarrierText('ab\u{1F600}', 3))).toBe('ab');
  });

  test('drops lone surrogates already in the text', () => {
    expect(decodeURIComponent(encodeHudCarrierText('x\uD800y\uDC00z', 20))).toBe('xyz');
  });
});
