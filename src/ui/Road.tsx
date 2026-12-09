import { useLayoutEffect, useMemo, useRef } from 'react';
import { addDays, formatDateShort, type LocalDate } from '../lib/dates';
import { dayIndex, type Period } from '../lib/period';
import type { PaceResult } from '../lib/plan';
import type { PlanRuleItem } from '../plan/usePlan';
import { cx } from './primitives/cx';

export type RoadProps = {
  period: Period;
  idx: number;
  pace: PaceResult;
  bills: ReadonlyArray<PlanRuleItem>;
  periodMode?: 'payday' | 'start_day';
  today?: LocalDate;
};

type UnpaidBillItem = PlanRuleItem & { due: LocalDate };

const LABEL_GAP_PX = 8;

export function placeRow(el: HTMLElement): void {
  const width = el.clientWidth || el.getBoundingClientRect().width;
  const labels = Array.from(el.querySelectorAll<HTMLElement>('.lbl'));
  el.classList.remove('two');
  for (const label of labels) {
    label.style.visibility = '';
    label.classList.remove('l2nd');
  }
  if (width <= 0) {
    return;
  }

  const positions: Array<[number, number]> = labels.map((label) => {
    const labelWidth =
      label.offsetWidth || label.getBoundingClientRect().width;
    const at = Number(label.dataset.at ?? 0);
    const x = Math.max(
      0,
      Math.min(width - labelWidth, at * width - labelWidth / 2),
    );
    label.style.left = `${x}px`;
    return [x, x + labelWidth];
  });

  if (el.dataset.mode === 'hide-first') {
    if (
      positions.length > 1 &&
      positions[1][0] < positions[0][1] + LABEL_GAP_PX
    ) {
      labels[0].style.visibility = 'hidden';
    }
    return;
  }

  const lines: [Array<[number, number]>, Array<[number, number]>] = [[], []];
  const fits = (line: Array<[number, number]>, pos: [number, number]) =>
    line.every(
      (q) => pos[0] >= q[1] + LABEL_GAP_PX || pos[1] + LABEL_GAP_PX <= q[0],
    );

  labels.forEach((label, index) => {
    const pos = positions[index];
    if (fits(lines[0], pos)) {
      lines[0].push(pos);
    } else if (fits(lines[1], pos)) {
      lines[1].push(pos);
      label.classList.add('l2nd');
      el.classList.add('two');
    } else {
      label.style.visibility = 'hidden';
    }
  });
}

function compareBillOrder(a: UnpaidBillItem, b: UnpaidBillItem): number {
  if (a.due !== b.due) {
    return a.due < b.due ? -1 : 1;
  }
  if (a.row.sort_order !== b.row.sort_order) {
    return a.row.sort_order - b.row.sort_order;
  }
  return a.row.name.localeCompare(b.row.name);
}

export function Road({
  period,
  idx,
  pace,
  bills,
  periodMode = 'payday',
  today,
}: RoadProps) {
  const roadRef = useRef<HTMLDivElement | null>(null);

  const length = Math.max(1, period.length);
  const clampedIdx = Math.max(0, Math.min(length, idx));
  const clampedLastDay = Math.max(0, Math.min(length, pace.lastDay));
  const todayDate = today ?? addDays(period.start, idx - 1);

  const unpaidBills = useMemo(
    () =>
      bills
        .filter(
          (item): item is UnpaidBillItem => !item.paid && item.due !== null,
        )
        .sort(compareBillOrder),
    [bills],
  );

  useLayoutEffect(() => {
    const roadEl = roadRef.current;
    if (!roadEl) {
      return;
    }

    const layout = () => {
      const rows = roadEl.querySelectorAll<HTMLElement>('.lrow.place');
      rows.forEach((rowEl) => placeRow(rowEl));
    };

    layout();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(layout);
      observer.observe(roadEl);
    }

    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) {
          layout();
        }
      });
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [period, idx, pace, unpaidBills, periodMode, todayDate]);

  const pct = (days: number) => `${((days / length) * 100).toFixed(3)}%`;
  const isPaydayMode = periodMode === 'payday';
  const startLabel = formatDateShort(period.start);
  const todayLabel = formatDateShort(todayDate);
  const endHeading = isPaydayMode ? 'Gajian' : 'Akhir periode';
  const endDateLabel = isPaydayMode
    ? formatDateShort(period.nextPayday)
    : formatDateShort(period.end);

  const paceSummary =
    pace.uncovered > 0 && pace.outDate
      ? `Rencana habis ${formatDateShort(pace.outDate)}, ${pace.uncovered} hari tanpa rencana.`
      : isPaydayMode
        ? 'Rencana cukup sampai gajian.'
        : 'Rencana cukup sampai akhir periode.';

  const billsAria =
    unpaidBills.length > 0
      ? ` Tagihan belum dibayar: ${unpaidBills
          .map((item) => `${item.row.name} ${formatDateShort(item.due)}`)
          .join(', ')}.`
      : '';

  const ariaLabel = isPaydayMode
    ? `Jalur dari gajian ${startLabel} sampai gajian ${endDateLabel}. Hari ini ${todayLabel}. ${paceSummary}${billsAria}`
    : `Jalur dari awal periode ${startLabel} sampai akhir periode ${endDateLabel}. Hari ini ${todayLabel}. ${paceSummary}${billsAria}`;

  return (
    <>
      <div
        ref={roadRef}
        className="road"
        id="road"
        role="img"
        aria-label={ariaLabel}
      >
        <div className="lrow place" data-mode="stack">
          <span className="lbl" data-at={String(clampedIdx / length)}>
            <b>Hari ini</b> {todayLabel}
          </span>
          <span className="lbl" data-at="1">
            <b>{endHeading}</b> {endDateLabel}
          </span>
        </div>

        {unpaidBills.length > 0 ? (
          <div className="lrow bills place" data-mode="stack">
            {unpaidBills.map((item) => {
              const billIdx = Math.max(
                1,
                Math.min(length, dayIndex(period, item.due)),
              );
              return (
                <span
                  key={item.row.id}
                  className={cx('lbl', item.late && 'late')}
                  data-at={String((billIdx - 0.5) / length)}
                >
                  {item.row.name}
                </span>
              );
            })}
          </div>
        ) : null}

        <div className="rail">
          <div className="track">
            <span
              className="seg past"
              style={{ left: '0%', width: pct(clampedIdx) }}
            />
            <span
              className="seg proj"
              style={{
                left: pct(clampedIdx),
                width: pct(Math.max(0, clampedLastDay - clampedIdx)),
              }}
            />
            <span
              className="seg gap"
              style={{
                left: pct(clampedLastDay),
                width: pct(Math.max(0, length - clampedLastDay)),
              }}
            />
          </div>

          {unpaidBills.map((item) => {
            const billIdx = Math.max(
              1,
              Math.min(length, dayIndex(period, item.due)),
            );
            return (
              <span
                key={item.row.id}
                className={cx('tick', item.late && 'late')}
                style={{ left: pct(billIdx - 0.5) }}
              />
            );
          })}

          <span className="pin today" style={{ left: pct(clampedIdx) }} />
          {pace.uncovered > 0 ? (
            <span className="pin out" style={{ left: pct(clampedLastDay) }} />
          ) : null}
        </div>

        <div className="lrow place" data-mode="hide-first">
          <span className="lbl" data-at="0">
            {startLabel}
          </span>
          {pace.uncovered > 0 && pace.outDate ? (
            <span
              className="lbl out"
              data-at={String(clampedLastDay / length)}
            >
              <b>Habis</b> {formatDateShort(pace.outDate)}
            </span>
          ) : null}
        </div>
      </div>

      <ul className="legend" aria-hidden="true">
        <li>
          <i className="sw past" />
          sudah lewat
        </li>
        <li>
          <i className="sw proj" />
          masih tertutup rencana
        </li>
        <li>
          <i className="sw gap" />
          tanpa rencana
        </li>
      </ul>
    </>
  );
}
