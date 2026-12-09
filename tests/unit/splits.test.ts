import { describe, expect, it } from 'vitest';
import { periodFor } from '../../src/lib/period';
import {
  categoriesLabel,
  categoryPart,
  remapCategory,
  resolveSplit,
  spentByCategory,
  splitReading,
} from '../../src/lib/splits';
import type { TransactionRow } from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

const CAT_NAMES: Record<string, string> = {
  dapur: 'Dapur',
  anak: 'Anak',
  jajan: 'Jajan',
  lain: 'Lain-lain',
};

const catName = (id: string): string => CAT_NAMES[id] ?? id;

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

describe('resolveSplit', () => {
  it('fills a single empty amount with total minus filled parts', () => {
    expect(
      resolveSplit(
        420000n,
        [
          { categoryId: 'dapur', amount: 300000n },
          { categoryId: 'anak', amount: 85000n },
          { categoryId: 'lain', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: true,
      parts: [
        { category_id: 'dapur', amount: '300000' },
        { category_id: 'anak', amount: '85000' },
        { category_id: 'lain', amount: '35000' },
      ],
    });
  });

  it('accepts fully filled rows when sum matches total', () => {
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 60000n },
          { categoryId: 'anak', amount: 40000n },
        ],
        catName,
      ),
    ).toEqual({
      ok: true,
      parts: [
        { category_id: 'dapur', amount: '60000' },
        { category_id: 'anak', amount: '40000' },
      ],
    });
  });

  it('rejects fewer than two split rows', () => {
    expect(
      resolveSplit(100000n, [{ categoryId: 'dapur', amount: 100000n }], catName),
    ).toEqual({
      ok: false,
      message: 'Pilih minimal dua bagian kategori.',
      focusIndex: null,
    });
  });

  it('validates errors in exact spec 17.1 order and formats Rupiah values', () => {
    // 1. Missing category takes priority over duplicate or non-positive amounts.
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 0n },
          { categoryId: null, amount: null },
          { categoryId: 'dapur', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message: 'Pilih kategori untuk setiap bagian.',
      focusIndex: 1,
    });

    // 2. Duplicate category takes priority over non-positive or empty amounts.
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 0n },
          { categoryId: 'anak', amount: null },
          { categoryId: 'dapur', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Kategori Dapur dipilih dua kali. Gabungkan jumlahnya di satu bagian.',
      focusIndex: 2,
    });

    // 3. Non-positive amount takes priority over multiple empty amounts.
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 50000n },
          { categoryId: 'anak', amount: 0n },
          { categoryId: 'lain', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message: 'Jumlah setiap bagian harus lebih dari 0. Contoh: 38rb.',
      focusIndex: 1,
    });

    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: -5000n },
          { categoryId: 'anak', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message: 'Jumlah setiap bagian harus lebih dari 0. Contoh: 38rb.',
      focusIndex: 0,
    });

    // 4. More than one empty amount.
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 40000n },
          { categoryId: 'anak', amount: null },
          { categoryId: 'lain', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Isi jumlah setiap bagian. Satu bagian boleh dikosongkan, nanti diisi sisanya.',
      focusIndex: 1,
    });

    // 5. One empty amount with zero or negative remainder.
    expect(
      resolveSplit(
        420000n,
        [
          { categoryId: 'dapur', amount: 300000n },
          { categoryId: 'anak', amount: 120000n },
          { categoryId: 'lain', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Bagian lain sudah Rp420.000, tidak ada sisa untuk bagian yang kosong.',
      focusIndex: 2,
    });

    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 110000n },
          { categoryId: 'anak', amount: null },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Bagian lain sudah Rp110.000, tidak ada sisa untuk bagian yang kosong.',
      focusIndex: 1,
    });

    // 6. Sum mismatch when all rows are filled.
    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 60000n },
          { categoryId: 'anak', amount: 30000n },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Jumlah semua bagian Rp90.000, belum sama dengan Rp100.000. Selisih Rp10.000.',
      focusIndex: null,
    });

    expect(
      resolveSplit(
        100000n,
        [
          { categoryId: 'dapur', amount: 60000n },
          { categoryId: 'anak', amount: 50000n },
        ],
        catName,
      ),
    ).toEqual({
      ok: false,
      message:
        'Jumlah semua bagian Rp110.000, belum sama dengan Rp100.000. Selisih Rp10.000.',
      focusIndex: null,
    });
  });
});

describe('splitReading', () => {
  it('produces all five live reading states from spec 17.1', () => {
    expect(
      splitReading(null, [
        { categoryId: 'dapur', amount: 50000n },
        { categoryId: 'anak', amount: null },
      ]),
    ).toBe('Tulis jumlah total dulu di atas.');

    expect(
      splitReading(0n, [
        { categoryId: 'dapur', amount: null },
        { categoryId: 'anak', amount: null },
      ]),
    ).toBe('Tulis jumlah total dulu di atas.');

    expect(
      splitReading(100000n, [
        { categoryId: 'dapur', amount: 70000n },
        { categoryId: 'anak', amount: 40000n },
      ]),
    ).toBe('Bagiannya lebih Rp10.000 dari jumlah total.');

    expect(
      splitReading(100000n, [
        { categoryId: 'dapur', amount: 60000n },
        { categoryId: 'anak', amount: 40000n },
      ]),
    ).toBe('Terbagi semua.');

    expect(
      splitReading(100000n, [
        { categoryId: 'dapur', amount: 60000n },
        { categoryId: 'anak', amount: null },
      ]),
    ).toBe('Sisa Rp40.000 masuk ke bagian yang masih kosong.');

    expect(
      splitReading(100000n, [
        { categoryId: 'dapur', amount: 60000n },
        { categoryId: 'anak', amount: null },
        { categoryId: 'lain', amount: null },
      ]),
    ).toBe('Terbagi Rp60.000 dari Rp100.000. Sisa Rp40.000 belum dibagi.');

    expect(
      splitReading(100000n, [
        { categoryId: 'dapur', amount: 60000n },
        { categoryId: 'anak', amount: 20000n },
      ]),
    ).toBe('Terbagi Rp80.000 dari Rp100.000. Sisa Rp20.000 belum dibagi.');
  });
});

describe('categoryPart and spentByCategory', () => {
  const period = periodFor(25, '2026-12-08');

  it('returns category share for split and non-split active expenses only', () => {
    const splitTx = makeTx('t-split', {
      amount: '420000',
      category_id: 'dapur',
      splits: [
        { category_id: 'dapur', amount: '300000' },
        { category_id: 'anak', amount: '85000' },
        { category_id: 'lain', amount: '35000' },
      ],
    });
    const plainTx = makeTx('t-plain', {
      amount: '50000',
      category_id: 'dapur',
    });
    const deletedTx = makeTx('t-del', {
      amount: '999000',
      category_id: 'dapur',
      deleted_at: '2026-12-05T01:00:00.000Z',
    });
    const incomeTx = makeTx('t-in', {
      kind: 'income',
      amount: '8000000',
      category_id: 'dapur',
    });

    expect(categoryPart(splitTx, 'anak')).toBe(85000n);
    expect(categoryPart(splitTx, 'jajan')).toBe(0n);
    expect(categoryPart(plainTx, 'dapur')).toBe(50000n);
    expect(categoryPart(deletedTx, 'dapur')).toBe(0n);
    expect(categoryPart(incomeTx, 'dapur')).toBe(0n);
  });

  it('spentByCategory counts split parts and excludes rule_id, out-of-period, and deleted rows', () => {
    const txs: TransactionRow[] = [
      makeTx('t1', {
        occurred_on: '2026-11-25',
        amount: '420000',
        category_id: 'dapur',
        splits: [
          { category_id: 'dapur', amount: '300000' },
          { category_id: 'anak', amount: '85000' },
          { category_id: 'lain', amount: '35000' },
        ],
      }),
      makeTx('t2', {
        occurred_on: '2026-12-24',
        amount: '55000',
        category_id: 'dapur',
      }),
      makeTx('t-bill', {
        occurred_on: '2026-12-03',
        amount: '350000',
        category_id: 'lain',
        rule_id: 'rule-internet',
      }),
      makeTx('t-del', {
        occurred_on: '2026-12-05',
        amount: '90000',
        category_id: 'anak',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
      makeTx('t-outside', {
        occurred_on: '2026-12-25',
        amount: '100000',
        category_id: 'dapur',
      }),
      makeTx('t-income', {
        kind: 'income',
        occurred_on: '2026-12-01',
        amount: '8000000',
        category_id: 'dapur',
      }),
      makeTx('t-annual', {
        kind: 'expense',
        occurred_on: '2026-12-04',
        amount: '450000',
        category_id: 'dapur',
        goal_id: 'g-stnk',
      }),
    ];

    const spent = spentByCategory(txs, period);
    expect(spent.get('dapur')).toBe(355000n);
    expect(spent.get('anak')).toBe(85000n);
    expect(spent.get('lain')).toBe(35000n);
    expect(spent.has('jajan')).toBe(false);
    expect(categoryPart(txs[txs.length - 1], 'dapur')).toBe(0n);
  });
});

describe('categoriesLabel', () => {
  it('formats 0, 1, 2, and 3+ category names cleanly', () => {
    expect(categoriesLabel([])).toBe('');
    expect(categoriesLabel(['Dapur'])).toBe('Dapur');
    expect(categoriesLabel(['Dapur', 'Anak'])).toBe('Dapur dan Anak');
    expect(categoriesLabel(['Dapur', 'Anak', 'Lain-lain'])).toBe(
      'Dapur, Anak, dan 1 lainnya',
    );
    expect(categoriesLabel(['Dapur', 'Anak', 'Lain-lain', 'Rumah'])).toBe(
      'Dapur, Anak, dan 2 lainnya',
    );
  });
});

describe('remapCategory', () => {
  it('collapses two-part split into non-split when parts merge into one category', () => {
    const tx = makeTx('t1', {
      amount: '100000',
      category_id: 'jajan',
      splits: [
        { category_id: 'jajan', amount: '60000' },
        { category_id: 'lain', amount: '40000' },
      ],
    });

    expect(remapCategory(tx, 'jajan', 'lain')).toEqual({
      category_id: 'lain',
      splits: null,
    });
  });

  it('merges duplicate parts and preserves first-seen order when multiple parts remain', () => {
    const tx = makeTx('t2', {
      amount: '420000',
      category_id: 'jajan',
      splits: [
        { category_id: 'jajan', amount: '120000' },
        { category_id: 'dapur', amount: '200000' },
        { category_id: 'lain', amount: '100000' },
      ],
    });

    expect(remapCategory(tx, 'jajan', 'lain')).toEqual({
      category_id: 'lain',
      splits: [
        { category_id: 'lain', amount: '220000' },
        { category_id: 'dapur', amount: '200000' },
      ],
    });
  });

  it('swaps category_id on non-split transactions only when it matches fromId', () => {
    const matching = makeTx('t3', { category_id: 'jajan', splits: null });
    const other = makeTx('t4', { category_id: 'dapur', splits: null });

    expect(remapCategory(matching, 'jajan', 'lain')).toEqual({
      category_id: 'lain',
      splits: null,
    });
    expect(remapCategory(other, 'jajan', 'lain')).toEqual({
      category_id: 'dapur',
      splits: null,
    });
  });
});
