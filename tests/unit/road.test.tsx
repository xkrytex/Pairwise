import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LocalDate } from '../../src/lib/dates';
import { periodFor } from '../../src/lib/period';
import type { PaceResult } from '../../src/lib/plan';
import type { PlanRuleItem } from '../../src/plan/usePlan';
import type { RecurringRuleRow } from '../../src/sync/tables';
import { Road, placeRow } from '../../src/ui/Road';

const HOUSEHOLD_ID = '22222222-2222-4222-8222-222222222222';

function makeRule(
  id: string,
  name: string,
  dayOfMonth: number,
  overrides: Partial<RecurringRuleRow> = {},
): RecurringRuleRow {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    hlc: '000000000000001-00000-00000000000000000000000000000001',
    updated_by: 'user-1',
    deleted_at: null,
    server_seq: 1,
    created_at: '2026-11-25T00:00:00.000Z',
    name,
    amount: '350000',
    day_of_month: dayOfMonth,
    wallet_id: 'w-bca',
    category_id: null,
    is_subscription: false,
    remaining_count: null,
    loan_principal: null,
    loan_total_count: null,
    sort_order: 0,
    ...overrides,
  };
}

function makePlanRule(
  id: string,
  name: string,
  due: LocalDate,
  opts: { paid?: boolean; late?: boolean; dayOfMonth?: number } = {},
): PlanRuleItem {
  return {
    row: makeRule(id, name, opts.dayOfMonth ?? Number(due.split('-')[2])),
    due,
    paid: opts.paid ?? false,
    late: opts.late ?? false,
  };
}

const originalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalResizeObserver;
});

describe('Road and placeRow', () => {
  test('renders role="img" with aria-label containing outDate, unpaid bills only, ticks, pins, and aria-hidden legend', () => {
    const period = periodFor(25, '2026-12-08');
    const paceRes: PaceResult = {
      spent: 1_500_000n,
      left: 1_000_000n,
      lastDay: 25,
      uncovered: 5,
      outDate: '2026-12-20',
      noPlan: false,
    };
    const bills: PlanRuleItem[] = [
      makePlanRule('r-paid', 'Internet', '2026-11-27', { paid: true }),
      makePlanRule('r-listrik', 'Listrik', '2026-12-11', { paid: false, late: false }),
      makePlanRule('r-hp', 'Cicilan HP', '2026-12-21', { paid: false, late: true }),
    ];

    const { container } = render(
      <Road period={period} idx={14} pace={paceRes} bills={bills} />,
    );

    const img = screen.getByRole('img');
    const aria = img.getAttribute('aria-label') ?? '';
    expect(aria).toContain('Jalur dari gajian 25 Nov sampai gajian 25 Des.');
    expect(aria).toContain('Hari ini 8 Des.');
    expect(aria).toContain('Rencana habis 20 Des, 5 hari tanpa rencana.');
    expect(aria).toContain('Tagihan belum dibayar: Listrik 11 Des, Cicilan HP 21 Des.');
    expect(aria).not.toContain('Internet');

    expect(container.querySelector('.seg.past')).not.toBeNull();
    expect(container.querySelector('.seg.proj')).not.toBeNull();
    expect(container.querySelector('.seg.gap')).not.toBeNull();
    expect(container.querySelector('.pin.today')).not.toBeNull();
    expect(container.querySelector('.pin.out')).not.toBeNull();
    expect(container.querySelectorAll('.tick')).toHaveLength(2);
    expect(container.querySelectorAll('.tick.late')).toHaveLength(1);
    expect(container.querySelector('.lrow.bills .lbl.late')?.textContent).toBe('Cicilan HP');
    expect(container.textContent).toContain('Habis 20 Des');
    expect(container.textContent).toContain('Gajian 25 Des');

    const legend = container.querySelector('.legend');
    expect(legend?.getAttribute('aria-hidden')).toBe('true');
  });

  test('renders sufficient status without pin.out or Habis label, and supports start_day top label', () => {
    const period = periodFor(25, '2026-12-08');
    const paceRes: PaceResult = {
      spent: 500_000n,
      left: 2_500_000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    };

    const { container } = render(
      <Road
        period={period}
        idx={14}
        pace={paceRes}
        bills={[]}
        periodMode="start_day"
      />,
    );

    const img = screen.getByRole('img');
    expect(img.getAttribute('aria-label')).toContain('Rencana cukup sampai akhir periode.');
    expect(container.querySelector('.pin.out')).toBeNull();
    expect(container.textContent).not.toContain('Habis');
    expect(container.textContent).toContain('Akhir periode 24 Des');
  });

  test('placeRow stacks colliding labels in stack mode and hides 3rd colliding label', () => {
    const row = document.createElement('div');
    row.className = 'lrow bills place';
    row.dataset.mode = 'stack';

    const l1 = document.createElement('span');
    l1.className = 'lbl';
    l1.dataset.at = '0.45';
    l1.textContent = 'Listrik';

    const l2 = document.createElement('span');
    l2.className = 'lbl';
    l2.dataset.at = '0.50';
    l2.textContent = 'BPJS';

    const l3 = document.createElement('span');
    l3.className = 'lbl';
    l3.dataset.at = '0.52';
    l3.textContent = 'Air PDAM';

    row.append(l1, l2, l3);
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: 300 });
    Object.defineProperty(l1, 'offsetWidth', { configurable: true, value: 80 });
    Object.defineProperty(l2, 'offsetWidth', { configurable: true, value: 80 });
    Object.defineProperty(l3, 'offsetWidth', { configurable: true, value: 80 });

    placeRow(row);

    expect(row.classList.contains('two')).toBe(true);
    expect(l1.classList.contains('l2nd')).toBe(false);
    expect(l1.style.visibility).toBe('');
    expect(l2.classList.contains('l2nd')).toBe(true);
    expect(l2.style.visibility).toBe('');
    expect(l3.style.visibility).toBe('hidden');
  });

  test('placeRow hides first label in hide-first mode when Habis collides with start date, and recomputes via ResizeObserver', () => {
    let observerCallback: ResizeObserverCallback | null = null;
    const observeMock = vi.fn();
    const disconnectMock = vi.fn();

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe = observeMock;
      unobserve = vi.fn();
      disconnect = disconnectMock;
    }

    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    const period = periodFor(25, '2026-11-26');
    const paceRes: PaceResult = {
      spent: 2_600_000n,
      left: 0n,
      lastDay: 2,
      uncovered: 28,
      outDate: '2026-11-27',
      noPlan: false,
    };

    const { container, unmount } = render(
      <Road period={period} idx={2} pace={paceRes} bills={[]} />,
    );

    const hideFirstRow = container.querySelector(
      '.lrow[data-mode="hide-first"]',
    ) as HTMLElement;
    const labels = Array.from(hideFirstRow.querySelectorAll<HTMLElement>('.lbl'));
    expect(labels).toHaveLength(2);

    // Mock narrow container (200px) so start date [0..80] and Habis [0..80] collide.
    let containerWidth = 200;
    vi.spyOn(hideFirstRow, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          width: containerWidth,
          height: 20,
          top: 0,
          left: 0,
          right: containerWidth,
          bottom: 20,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    for (const label of labels) {
      vi.spyOn(label, 'getBoundingClientRect').mockImplementation(
        () =>
          ({
            width: 80,
            height: 20,
            top: 0,
            left: 0,
            right: 80,
            bottom: 20,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect,
      );
    }

    expect(observeMock).toHaveBeenCalledTimes(1);

    act(() => {
      observerCallback?.([], {} as ResizeObserver);
    });
    expect(labels[0].style.visibility).toBe('hidden');
    expect(labels[1].style.visibility).toBe('');

    // Move Habis out far enough on a very wide container -> start date becomes visible again.
    containerWidth = 2000;
    act(() => {
      observerCallback?.([], {} as ResizeObserver);
    });
    expect(labels[0].style.visibility).toBe('');

    unmount();
    expect(disconnectMock).toHaveBeenCalledTimes(1);
  });

  test('renders cleanly when ResizeObserver is undefined', () => {
    // @ts-expect-error simulating jsdom without ResizeObserver
    globalThis.ResizeObserver = undefined;

    const period = periodFor(25, '2026-12-08');
    const paceRes: PaceResult = {
      spent: 500_000n,
      left: 2_500_000n,
      lastDay: 30,
      uncovered: 0,
      outDate: null,
      noPlan: false,
    };

    const { container } = render(
      <Road period={period} idx={14} pace={paceRes} bills={[]} />,
    );
    expect(container.querySelector('.road')).not.toBeNull();
  });
});
