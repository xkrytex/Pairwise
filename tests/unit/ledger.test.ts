import { describe, expect, test } from 'vitest';
import {
  describeTx,
  inPeriod,
  isDailyWallet,
  matchesFilter,
  spentInPeriod,
  walletBalance,
  type TxContext,
} from '../../src/lib/ledger';
import type { Period } from '../../src/lib/period';
import type {
  CategoryRow,
  TransactionRow,
  WalletKind,
  WalletRow,
} from '../../src/sync/tables';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeWallet(
  id: string,
  name: string,
  kind: WalletKind = 'bank',
  overrides: Partial<WalletRow> = {},
): WalletRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: 'me',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    name,
    kind,
    owner_user_id: null,
    currency: 'IDR',
    opening_balance: '0',
    reconciled_on: null,
    sort_order: 0,
    ...overrides,
  };
}

function makeCategory(
  id: string,
  name: string,
  overrides: Partial<CategoryRow> = {},
): CategoryRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: 'me',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    name,
    kind: 'expense',
    parent_id: null,
    icon: null,
    group_kind: 'needs',
    sort_order: 0,
    ...overrides,
  };
}

function makeTx(
  id: string,
  overrides: Partial<TransactionRow> = {},
): TransactionRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '0001',
    updated_by: 'me',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    kind: 'expense',
    occurred_on: '2026-12-10',
    wallet_id: 'w-bca',
    to_wallet_id: null,
    amount: '10000',
    category_id: 'cat-dapur',
    paid_by: 'me',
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

describe('walletBalance', () => {
  test('sums opening balance and active transactions across all four kinds and ignores deleted rows', () => {
    const bca = makeWallet('w-bca', 'BCA', 'bank', {
      opening_balance: '100000',
    });

    const txs: TransactionRow[] = [
      makeTx('t-in', {
        kind: 'income',
        wallet_id: 'w-bca',
        amount: '50000',
        category_id: null,
      }),
      makeTx('t-out', {
        kind: 'expense',
        wallet_id: 'w-bca',
        amount: '20000',
      }),
      makeTx('t-xfer-out', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-tunai',
        amount: '30000',
        category_id: null,
      }),
      makeTx('t-xfer-in', {
        kind: 'transfer',
        wallet_id: 'w-tunai',
        to_wallet_id: 'w-bca',
        amount: '10000',
        category_id: null,
      }),
      makeTx('t-adj', {
        kind: 'adjustment',
        wallet_id: 'w-bca',
        amount: '-5000',
        category_id: null,
      }),
      makeTx('t-other', {
        kind: 'income',
        wallet_id: 'w-tunai',
        amount: '999000',
        category_id: null,
      }),
      makeTx('t-del-in', {
        kind: 'income',
        wallet_id: 'w-bca',
        amount: '75000',
        deleted_at: '2026-12-11T00:00:00.000Z',
        category_id: null,
      }),
      makeTx('t-del-xfer', {
        kind: 'transfer',
        wallet_id: 'w-tunai',
        to_wallet_id: 'w-bca',
        amount: '40000',
        deleted_at: '2026-12-11T00:00:00.000Z',
        category_id: null,
      }),
    ];

    expect(walletBalance(bca, txs)).toBe(105000n);
  });

  test('preserves arbitrary-precision bigint arithmetic', () => {
    const bca = makeWallet('w-bca', 'BCA', 'bank', {
      opening_balance: '9007199254740993',
    });
    const txs = [
      makeTx('t-big', {
        kind: 'income',
        wallet_id: 'w-bca',
        amount: '2',
        category_id: null,
      }),
    ];

    expect(walletBalance(bca, txs)).toBe(9007199254740995n);
  });
});

describe('isDailyWallet', () => {
  test.each<[WalletKind, boolean]>([
    ['cash', true],
    ['bank', true],
    ['ewallet', true],
    ['holding', false],
    ['credit_card', false],
    ['paylater', false],
    ['investment', false],
    ['gold', false],
    ['receivable', false],
    ['debt', false],
    ['arisan', false],
  ])('isDailyWallet(%s) -> %s', (kind, expected) => {
    expect(isDailyWallet(makeWallet('w-1', 'Dompet', kind))).toBe(expected);
  });
});

describe('inPeriod and spentInPeriod', () => {
  const period: Period = {
    start: '2026-11-25',
    end: '2026-12-24',
    length: 30,
    nextPayday: '2026-12-25',
  };

  test('inPeriod checks inclusive boundaries and excludes deleted transactions', () => {
    expect(inPeriod(makeTx('t1', { occurred_on: '2026-11-25' }), period)).toBe(true);
    expect(inPeriod(makeTx('t2', { occurred_on: '2026-12-24' }), period)).toBe(true);
    expect(inPeriod(makeTx('t3', { occurred_on: '2026-11-24' }), period)).toBe(false);
    expect(inPeriod(makeTx('t4', { occurred_on: '2026-12-25' }), period)).toBe(false);
    expect(
      inPeriod(
        makeTx('t5', {
          occurred_on: '2026-12-10',
          deleted_at: '2026-12-10T10:00:00.000Z',
        }),
        period,
      ),
    ).toBe(false);
  });

  test('spentInPeriod sums only non-deleted expenses inside period including admin fees', () => {
    const txs: TransactionRow[] = [
      makeTx('e1', { kind: 'expense', occurred_on: '2026-11-25', amount: '25000' }),
      makeTx('e-admin', {
        kind: 'expense',
        occurred_on: '2026-12-10',
        amount: '2500',
        parent_id: 'xfer-1',
      }),
      makeTx('e-out-of-period', {
        kind: 'expense',
        occurred_on: '2026-12-25',
        amount: '100000',
      }),
      makeTx('e-deleted', {
        kind: 'expense',
        occurred_on: '2026-12-05',
        amount: '50000',
        deleted_at: '2026-12-06T00:00:00.000Z',
      }),
      makeTx('in-1', {
        kind: 'income',
        occurred_on: '2026-12-01',
        amount: '5000000',
        category_id: null,
      }),
      makeTx('xfer-1', {
        kind: 'transfer',
        occurred_on: '2026-12-10',
        to_wallet_id: 'w-tunai',
        amount: '300000',
        category_id: null,
      }),
      makeTx('adj-1', {
        kind: 'adjustment',
        occurred_on: '2026-12-10',
        amount: '-10000',
        category_id: null,
      }),
    ];

    expect(spentInPeriod(txs, period)).toBe(27500n);
  });
});

describe('describeTx', () => {
  function makeContext(): TxContext {
    return {
      wallets: new Map([
        ['w-bca', makeWallet('w-bca', 'BCA', 'bank')],
        ['w-tunai', makeWallet('w-tunai', 'Tunai', 'cash')],
        [
          'w-del',
          makeWallet('w-del', 'Dompet Lama', 'cash', {
            deleted_at: '2026-12-01T00:00:00.000Z',
          }),
        ],
      ]),
      categories: new Map([
        ['cat-dapur', makeCategory('cat-dapur', 'Dapur')],
        ['cat-anak', makeCategory('cat-anak', 'Anak')],
        ['cat-lain', makeCategory('cat-lain', 'Lain-lain')],
        [
          'cat-del',
          makeCategory('cat-del', 'Kategori Lama', {
            deleted_at: '2026-12-01T00:00:00.000Z',
          }),
        ],
      ]),
      members: new Map([
        ['me', 'Suami'],
        ['rina', 'Rina'],
      ]),
      meId: 'me',
    };
  }

  test('formats expense with category, wallet, and Kamu', () => {
    const view = describeTx(
      makeTx('tx-exp', {
        kind: 'expense',
        wallet_id: 'w-bca',
        category_id: 'cat-dapur',
        paid_by: 'me',
        amount: '20000',
        note: '  Sayur bayam  ',
      }),
      makeContext(),
    );

    expect(view).toEqual({
      title: 'Sayur bayam',
      meta: 'Dapur, BCA, Kamu',
      amount: 'Rp20.000',
      sign: '-',
    });
  });

  test('formats income with +Rp amount', () => {
    const view = describeTx(
      makeTx('tx-inc', {
        kind: 'income',
        wallet_id: 'w-bca',
        category_id: null,
        paid_by: 'me',
        amount: '5000000',
        note: 'Gaji Desember',
      }),
      makeContext(),
    );

    expect(view).toEqual({
      title: 'Gaji Desember',
      meta: 'Uang masuk ke BCA, Kamu',
      amount: '+Rp5.000.000',
      sign: '+',
    });
  });

  test('formats transfer with default title and source ke destination, partner name', () => {
    const view = describeTx(
      makeTx('tx-xfer', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-tunai',
        category_id: null,
        paid_by: 'rina',
        amount: '300000',
        note: null,
      }),
      makeContext(),
    );

    expect(view).toEqual({
      title: 'Pindah uang',
      meta: 'BCA ke Tunai, Rina',
      amount: 'Rp300.000',
      sign: '',
    });
  });

  test('formats negative and positive adjustment', () => {
    const ctx = makeContext();
    const negView = describeTx(
      makeTx('tx-adj-neg', {
        kind: 'adjustment',
        wallet_id: 'w-tunai',
        category_id: null,
        paid_by: 'me',
        amount: '-5000',
        note: null,
      }),
      ctx,
    );

    expect(negView).toEqual({
      title: 'Koreksi saldo',
      meta: 'Tunai, Kamu',
      amount: '-Rp5.000',
      sign: '-',
    });

    const posView = describeTx(
      makeTx('tx-adj-pos', {
        kind: 'adjustment',
        wallet_id: 'w-tunai',
        category_id: null,
        paid_by: 'rina',
        amount: '15000',
        note: 'Selisih kasir',
      }),
      ctx,
    );

    expect(posView).toEqual({
      title: 'Selisih kasir',
      meta: 'Tunai, Rina',
      amount: '+Rp15.000',
      sign: '+',
    });
  });

  test('falls back to Tanpa kategori and dompet terhapus for missing or soft-deleted entries', () => {
    const ctx = makeContext();

    const missingExpense = describeTx(
      makeTx('tx-miss', {
        kind: 'expense',
        wallet_id: 'w-missing',
        category_id: 'cat-missing',
        paid_by: null,
        amount: '12000',
        note: '',
      }),
      ctx,
    );
    expect(missingExpense).toEqual({
      title: 'Tanpa kategori',
      meta: 'Tanpa kategori, dompet terhapus',
      amount: 'Rp12.000',
      sign: '-',
    });

    const softDeletedTransfer = describeTx(
      makeTx('tx-del-ref', {
        kind: 'transfer',
        wallet_id: 'w-del',
        to_wallet_id: 'w-tunai',
        category_id: 'cat-del',
        paid_by: 'unknown-member',
        amount: '10000',
        note: null,
      }),
      ctx,
    );
    expect(softDeletedTransfer).toEqual({
      title: 'Pindah uang',
      meta: 'dompet terhapus ke Tunai, Pasangan',
      amount: 'Rp10.000',
      sign: '',
    });
  });

  test('formats split expense with categoriesLabel for 2 and 3+ parts, bill expense with Tagihan, and appends #tags to meta', () => {
    const ctx = makeContext();

    const splitTwo = describeTx(
      makeTx('tx-split-2', {
        kind: 'expense',
        wallet_id: 'w-tunai',
        category_id: 'cat-dapur',
        paid_by: 'me',
        amount: '100000',
        note: 'Indomaret',
        splits: [
          { category_id: 'cat-dapur', amount: '60000' },
          { category_id: 'cat-anak', amount: '40000' },
        ],
      }),
      ctx,
    );
    expect(splitTwo).toEqual({
      title: 'Indomaret',
      meta: 'Dapur dan Anak, Tunai, Kamu',
      amount: 'Rp100.000',
      sign: '-',
    });

    const splitThree = describeTx(
      makeTx('tx-split-3', {
        kind: 'expense',
        wallet_id: 'w-bca',
        category_id: 'cat-dapur',
        paid_by: 'me',
        amount: '420000',
        note: 'Belanja bulanan',
        splits: [
          { category_id: 'cat-dapur', amount: '300000' },
          { category_id: 'cat-anak', amount: '85000' },
          { category_id: 'cat-lain', amount: '35000' },
        ],
        tags: ['mudik2027', 'renov-dapur'],
      }),
      ctx,
    );
    expect(splitThree).toEqual({
      title: 'Belanja bulanan',
      meta: 'Dapur, Anak, dan 1 lainnya, BCA, Kamu, #mudik2027 #renov-dapur',
      amount: 'Rp420.000',
      sign: '-',
    });

    const billTx = describeTx(
      makeTx('tx-bill', {
        kind: 'expense',
        wallet_id: 'w-bca',
        category_id: 'cat-lain',
        rule_id: 'rule-internet',
        paid_by: 'me',
        amount: '350000',
        note: 'Internet',
        tags: ['rutin'],
      }),
      ctx,
    );
    expect(billTx).toEqual({
      title: 'Internet',
      meta: 'Tagihan, BCA, Kamu, #rutin',
      amount: 'Rp350.000',
      sign: '-',
    });

    const taggedTransfer = describeTx(
      makeTx('tx-xfer-tag', {
        kind: 'transfer',
        wallet_id: 'w-bca',
        to_wallet_id: 'w-tunai',
        category_id: null,
        paid_by: 'rina',
        amount: '200000',
        note: 'Bekal jalan',
        tags: ['mudik2027'],
      }),
      ctx,
    );
    expect(taggedTransfer.meta).toBe('BCA ke Tunai, Rina, #mudik2027');
  });

  test('formats debt adjustment and annual cost goal expense and filters them into move/out groups', () => {
    const ctx = makeContext();
    ctx.wallets.set('w-save', makeWallet('w-save', 'Tabungan Jago', 'savings'));

    const debtTx = makeTx('tx-debt', {
      kind: 'adjustment',
      wallet_id: 'w-bca',
      category_id: null,
      paid_by: 'me',
      amount: '-250000',
      note: 'Bayar utang ke Kak Dewi',
      debt_id: 'd-dewi',
    });
    const debtView = describeTx(debtTx, ctx);
    expect(debtView).toEqual({
      title: 'Bayar utang ke Kak Dewi',
      meta: 'BCA, Kamu',
      amount: '-Rp250.000',
      sign: '-',
    });
    expect(matchesFilter(debtTx, debtView, { q: '', type: 'move', walletId: null })).toBe(true);
    expect(matchesFilter(debtTx, debtView, { q: '', type: 'out', walletId: null })).toBe(false);

    const annualTx = makeTx('tx-annual', {
      kind: 'expense',
      wallet_id: 'w-save',
      category_id: null,
      paid_by: 'me',
      amount: '450000',
      note: 'Pajak motor',
      goal_id: 'g-stnk',
    });
    const annualView = describeTx(annualTx, ctx);
    expect(annualView).toEqual({
      title: 'Pajak motor',
      meta: 'Biaya tahunan, dari Tabungan Jago, Kamu',
      amount: 'Rp450.000',
      sign: '-',
    });
    expect(matchesFilter(annualTx, annualView, { q: '', type: 'out', walletId: null })).toBe(true);
    expect(matchesFilter(annualTx, annualView, { q: '', type: 'move', walletId: null })).toBe(false);
  });
});

describe('matchesFilter', () => {
  const ctx: TxContext = {
    wallets: new Map([
      ['w-bca', makeWallet('w-bca', 'BCA', 'bank')],
      ['w-tunai', makeWallet('w-tunai', 'Tunai', 'cash')],
    ]),
    categories: new Map([['cat-dapur', makeCategory('cat-dapur', 'Dapur')]]),
    members: new Map([
      ['me', 'Suami'],
      ['rina', 'Rina'],
    ]),
    meId: 'me',
  };

  test('matches query case-insensitively against partner name, title, note, and amount', () => {
    const tx = makeTx('t-rina', {
      kind: 'expense',
      wallet_id: 'w-bca',
      category_id: 'cat-dapur',
      paid_by: 'rina',
      amount: '45000',
      note: 'Belanja sayur',
    });
    const view = describeTx(tx, ctx);

    expect(matchesFilter(tx, view, { q: 'rina', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tx, view, { q: '  RINA ', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tx, view, { q: 'SAYUR', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tx, view, { q: '45.000', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tx, view, { q: 'bensin', type: 'all', walletId: null })).toBe(false);
  });

  test('filters move across transfer and adjustment, out for expense, in for income', () => {
    const exp = makeTx('t-out', { kind: 'expense', amount: '10000' });
    const inc = makeTx('t-in', { kind: 'income', amount: '10000', category_id: null });
    const xfer = makeTx('t-xfer', {
      kind: 'transfer',
      wallet_id: 'w-bca',
      to_wallet_id: 'w-tunai',
      amount: '10000',
      category_id: null,
    });
    const adj = makeTx('t-adj', { kind: 'adjustment', amount: '-5000', category_id: null });

    expect(matchesFilter(xfer, describeTx(xfer, ctx), { q: '', type: 'move', walletId: null })).toBe(true);
    expect(matchesFilter(adj, describeTx(adj, ctx), { q: '', type: 'move', walletId: null })).toBe(true);
    expect(matchesFilter(exp, describeTx(exp, ctx), { q: '', type: 'move', walletId: null })).toBe(false);
    expect(matchesFilter(inc, describeTx(inc, ctx), { q: '', type: 'move', walletId: null })).toBe(false);

    expect(matchesFilter(exp, describeTx(exp, ctx), { q: '', type: 'out', walletId: null })).toBe(true);
    expect(matchesFilter(inc, describeTx(inc, ctx), { q: '', type: 'out', walletId: null })).toBe(false);
    expect(matchesFilter(inc, describeTx(inc, ctx), { q: '', type: 'in', walletId: null })).toBe(true);
  });

  test('walletId matches both source wallet_id and destination to_wallet_id', () => {
    const xfer = makeTx('t-xfer', {
      kind: 'transfer',
      wallet_id: 'w-bca',
      to_wallet_id: 'w-tunai',
      amount: '10000',
      category_id: null,
    });
    const view = describeTx(xfer, ctx);

    expect(matchesFilter(xfer, view, { q: '', type: 'all', walletId: 'w-bca' })).toBe(true);
    expect(matchesFilter(xfer, view, { q: '', type: 'all', walletId: 'w-tunai' })).toBe(true);
    expect(matchesFilter(xfer, view, { q: '', type: 'all', walletId: 'w-ovo' })).toBe(false);
  });

  test('matches # queries by tag prefix only (never free-text note substring)', () => {
    const tagged = makeTx('t-tag', {
      note: 'Tiket kereta',
      tags: ['mudik2027', 'lebaran'],
    });
    const noteWithHash = makeTx('t-note-only', {
      note: 'Belanja #mudik di pasar',
      tags: [],
    });
    const untagged = makeTx('t-plain', {
      note: 'Sayur',
      tags: [],
    });

    const taggedView = describeTx(tagged, ctx);
    const noteWithHashView = describeTx(noteWithHash, ctx);
    const untaggedView = describeTx(untagged, ctx);

    expect(matchesFilter(tagged, taggedView, { q: '#mudik', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tagged, taggedView, { q: '  #Mudik ', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tagged, taggedView, { q: '#leb', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(tagged, taggedView, { q: '#other', type: 'all', walletId: null })).toBe(false);
    expect(matchesFilter(noteWithHash, noteWithHashView, { q: '#mudik', type: 'all', walletId: null })).toBe(false);
    expect(matchesFilter(tagged, taggedView, { q: '#', type: 'all', walletId: null })).toBe(true);
    expect(matchesFilter(untagged, untaggedView, { q: '#', type: 'all', walletId: null })).toBe(false);
  });
});
