import { describe, expect, it } from 'vitest';
import {
  parseTags,
  recentTags,
  TAG_PATTERN,
  tagTotal,
} from '../../src/lib/tags';
import type { TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeTx(
  id: string,
  overrides: Partial<TransactionRow> = {},
): TransactionRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: 'u1',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-05',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '100000',
    category_id: 'dapur',
    paid_by: 'u1',
    note: null,
    tags: [],
    parent_id: null,
    splits: null,
    goal_id: null,
    rule_id: null,
    debt_id: null,
    ...overrides,
  };
}

describe('TAG_PATTERN and parseTags', () => {
  it('enforces lowercase letters, digits, and hyphen up to 30 chars', () => {
    expect(TAG_PATTERN.test('mudik2027')).toBe(true);
    expect(TAG_PATTERN.test('renov-dapur')).toBe(true);
    expect(TAG_PATTERN.test('a'.repeat(30))).toBe(true);
    expect(TAG_PATTERN.test('a'.repeat(31))).toBe(false);
    expect(TAG_PATTERN.test('')).toBe(false);
    expect(TAG_PATTERN.test('Mudik')).toBe(false);
    expect(TAG_PATTERN.test('mudik_2027')).toBe(false);
    expect(TAG_PATTERN.test('ibu!')).toBe(false);
  });

  it('parses spaces/commas, strips leading #, lowercases, and deduplicates', () => {
    expect(parseTags('#Mudik2027, renov-dapur mudik2027')).toEqual([
      'mudik2027',
      'renov-dapur',
    ]);
    expect(parseTags('##Lebaran,  #lebaran , AC-baru ')).toEqual([
      'lebaran',
      'ac-baru',
    ]);
    expect(parseTags('')).toEqual([]);
    expect(parseTags('   ,  ')).toEqual([]);
  });

  it('returns null if any tag violates TAG_PATTERN', () => {
    expect(parseTags('a b!')).toBeNull();
    expect(parseTags('ultah ibu!')).toBeNull();
    expect(parseTags('mudik#2027')).toBeNull();
    expect(parseTags('a'.repeat(31))).toBeNull();
  });
});

describe('recentTags', () => {
  it('returns unique tags from latest active transactions ordered by created_at desc', () => {
    const txs: TransactionRow[] = [
      makeTx('t1', {
        created_at: '2026-12-01T08:00:00.000Z',
        tags: ['tag1', 'tag2'],
      }),
      makeTx('t2', {
        created_at: '2026-12-05T08:00:00.000Z',
        tags: ['tag3', 'tag1'],
      }),
      makeTx('t3', {
        created_at: '2026-12-06T08:00:00.000Z',
        hlc: '000000000000001-00000-00000000000000000000000000000001',
        tags: ['tag4'],
      }),
      makeTx('t4', {
        created_at: '2026-12-06T08:00:00.000Z',
        hlc: '000000000000002-00000-00000000000000000000000000000001',
        tags: ['tag5', 'tag6'],
      }),
      makeTx('t-del', {
        created_at: '2026-12-10T08:00:00.000Z',
        deleted_at: '2026-12-10T09:00:00.000Z',
        tags: ['deleted-tag'],
      }),
    ];

    expect(recentTags(txs)).toEqual(['tag5', 'tag6', 'tag4', 'tag3', 'tag1']);
    expect(recentTags(txs, 3)).toEqual(['tag5', 'tag6', 'tag4']);
  });
});

describe('tagTotal', () => {
  it('sums active expenses including bills across all periods and excludes deleted or non-expense', () => {
    const txs: TransactionRow[] = [
      makeTx('t1', {
        occurred_on: '2026-10-01',
        amount: '143000',
        tags: ['ultahibu'],
      }),
      makeTx('t2', {
        occurred_on: '2026-12-05',
        amount: '285000',
        tags: ['ultahibu', 'lain'],
      }),
      makeTx('t-bill', {
        occurred_on: '2026-12-10',
        amount: '50000',
        rule_id: 'r1',
        tags: ['ultahibu'],
      }),
      makeTx('t-del', {
        occurred_on: '2026-12-11',
        amount: '100000',
        deleted_at: '2026-12-11T10:00:00.000Z',
        tags: ['ultahibu'],
      }),
      makeTx('t-in', {
        kind: 'income',
        occurred_on: '2026-12-12',
        amount: '500000',
        tags: ['ultahibu'],
      }),
      makeTx('t-xfer', {
        kind: 'transfer',
        to_wallet_id: 'w-tunai',
        amount: '200000',
        tags: ['ultahibu'],
      }),
    ];

    expect(tagTotal(txs, 'ultahibu')).toBe(478000n);
    expect(tagTotal(txs, 'none')).toBe(0n);
  });
});
