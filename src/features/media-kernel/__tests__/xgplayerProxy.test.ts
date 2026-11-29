import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickNearestMenuTier } from '../xgplayerProxy.ts';

// xgplayer 官方档位(小红书生产实证):li[cname] 为 2 / 1.5 / 1 / 0.75 / 0.5,
// 菜单 DOM 顺序即此降序。
const XHS_TIERS: Array<number | null> = [2, 1.5, 1, 0.75, 0.5];

describe('pickNearestMenuTier', () => {
  it('picks exact tier', () => {
    assert.equal(pickNearestMenuTier(XHS_TIERS, 1.5), 1.5);
    assert.equal(pickNearestMenuTier(XHS_TIERS, 0.75), 0.75);
  });

  it('snaps to nearest tier', () => {
    assert.equal(pickNearestMenuTier(XHS_TIERS, 1.1), 1);
    assert.equal(pickNearestMenuTier(XHS_TIERS, 1.3), 1.5);
    assert.equal(pickNearestMenuTier(XHS_TIERS, 0.1), 0.5);
  });

  it('rounds ties down to the slower tier', () => {
    assert.equal(pickNearestMenuTier(XHS_TIERS, 1.25), 1);
    assert.equal(pickNearestMenuTier(XHS_TIERS, 0.625), 0.5);
  });

  it('clamps requests beyond the menu range to the boundary tier', () => {
    assert.equal(pickNearestMenuTier(XHS_TIERS, 3), 2);
    assert.equal(pickNearestMenuTier(XHS_TIERS, 16), 2);
  });

  it('ignores invalid entries', () => {
    assert.equal(pickNearestMenuTier([null, NaN, 0, -1, 1.5], 1.1), 1.5);
  });

  it('returns null for empty or invalid lists', () => {
    assert.equal(pickNearestMenuTier([], 2), null);
    assert.equal(pickNearestMenuTier([null, NaN], 2), null);
  });
});
