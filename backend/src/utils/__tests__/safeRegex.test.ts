/**
 * Unit tests for the name-blacklist regex compile: the one definition shared by
 * the admin write path (which refuses what it returns null for) and the cache load.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { compileNameBlacklistRegex, compileUserRegex } from '../safeRegex';
import { canon } from '../textCanon';

describe('compileNameBlacklistRegex', () => {
  test('compiles an ordinary pattern, case-insensitively', () => {
    const regex = compileNameBlacklistRegex('^adm[i1]n');
    assert.ok(regex);
    assert.equal(regex.test('ADM1N-01'), true);
    assert.equal(regex.test('badmin'), false);
  });

  test('compiles the canonical form, so combining marks in the pattern do not matter', () => {
    const regex = compileNameBlacklistRegex('^cafe\u0301$');
    assert.ok(regex);
    assert.equal(regex.test('cafe'), true);
  });

  test('refuses nested quantifiers, the catastrophic-backtracking shape', () => {
    assert.equal(compileNameBlacklistRegex('(a+)+$'), null);
    assert.equal(compileNameBlacklistRegex('(.*)*x'), null);
    assert.equal(compileNameBlacklistRegex('[a-z]+*'), null);
  });

  test('refuses a pattern that does not compile or is too long', () => {
    assert.equal(compileNameBlacklistRegex('(unclosed'), null);
    assert.equal(compileNameBlacklistRegex('a'.repeat(201)), null);
    assert.equal(compileNameBlacklistRegex(''), null);
  });

  test('accepts exactly what the cache load accepts', () => {
    for (const pattern of ['^mod$', 'n[i1]ce', '(a+)+$', '(unclosed', '\\bstaff\\b']) {
      assert.equal(compileNameBlacklistRegex(pattern) === null, compileUserRegex(canon(pattern), 'test', 'iu') === null, pattern);
    }
  });
});
