import type {
  BillDueDays,
  BillInstance,
  DueDateChange,
} from '#/features/bills/bills-model';
import { ValidationError } from '#/lib/errors';

export function formatCurrency(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export function formatOrdinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
}

export function formatDueLabel(dayOfMonth: number): string {
  return `Due the ${formatOrdinal(dayOfMonth)}`;
}

export function formatPayDateLabel(payDate: number): string {
  return `Pay date ${formatOrdinal(payDate)}`;
}

export function clampDayToMonth(
  day: number,
  year: number,
  month: number,
): number {
  const daysInMonth = new Date(year, month, 0).getDate();
  return Math.min(daysInMonth, day);
}

/** The due day that applies in `monthKey` (`YYYY-MM`). */
export function dueDayFor(bill: BillDueDays, monthKey: string): number {
  let match: BillDueDays['previousDueDays'][number] | null = null;
  for (const previous of bill.previousDueDays) {
    if (previous.lastMonth < monthKey) continue;
    if (!match || previous.lastMonth < match.lastMonth) match = previous;
  }
  return match?.dueDayOfMonth ?? bill.dueDayOfMonth;
}

/** The bill's due date in one month, using the due day that applied then. */
export function cycleDueDateFor(
  bill: BillDueDays,
  year: number,
  month: number,
): string {
  const day = dueDayFor(bill, toMonthKey(year, month));
  return isoDate(year, month, clampDayToMonth(day, year, month));
}

/**
 * The first cycle at or after today that has no ledger row.
 *
 * "Unresolved", not "unpaid": a skip occupies `(billId, dueDate)` exactly as a
 * payment does, so the walk steps past a skipped cycle for the same reason it
 * steps past a paid one — that cycle is finished.
 *
 * The walk starts a month early when last month's cycle had its due date moved
 * into this month or later, because that cycle is still the next one owed.
 */
export function computeNearestUnresolvedDueDate(
  bill: BillDueDays,
  existingInstances: Pick<BillInstance, 'dueDate'>[],
  today: Date,
  createdAt?: Date,
  dueDateChanges: DueDateChange[] = [],
): string {
  const resolvedDates = new Set(existingInstances.map(i => i.dueDate));
  const createdAtDateStr = createdAt
    ? isoDate(
        createdAt.getFullYear(),
        createdAt.getMonth() + 1,
        createdAt.getDate(),
      )
    : null;
  let year = today.getFullYear();
  let month = today.getMonth() + 1;

  const monthStart = isoDate(year, month, 1);
  const prev = new Date(year, month - 2, 1);
  const prevCycle = cycleDueDateFor(
    bill,
    prev.getFullYear(),
    prev.getMonth() + 1,
  );
  const prevChange = dueDateChanges.find(c => c.cycleDueDate === prevCycle);
  if (prevChange && prevChange.newDueDate >= monthStart) {
    year = prev.getFullYear();
    month = prev.getMonth() + 1;
  }

  for (;;) {
    const dateStr = cycleDueDateFor(bill, year, month);
    const predatesBill =
      createdAtDateStr !== null && dateStr < createdAtDateStr;
    if (!predatesBill && !resolvedDates.has(dateStr)) {
      return dateStr;
    }
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
}

function toMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** The `YYYY-MM` that is `delta` months from the month of `iso`. */
function shiftMonthKey(iso: string, delta: number): string {
  const [year, month] = iso.split('-').map(Number) as [number, number];
  const shifted = new Date(year, month - 1 + delta, 1);
  return toMonthKey(shifted.getFullYear(), shifted.getMonth() + 1);
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Guards that a client-supplied `dueDate` names a real cycle of this bill.
 *
 * Every `dueDate` in the ledger must equal `cycleDueDateFor(bill, y, m)` for
 * some month — instances on any other date are invisible to state derivation
 * and show up as orphaned ledger rows. Cycles predating the bill are rejected for
 * the same reason the derivation walk skips them: the bill wasn't owed yet.
 */
export function assertCanonicalCycle(
  dueDate: string,
  bill: BillDueDays,
  createdAt: string,
): void {
  const [year, month, day] = dueDate.split('-').map(Number);
  if (!year || !month || !day) {
    throw new ValidationError('Invalid billing cycle date');
  }
  if (cycleDueDateFor(bill, year, month) !== dueDate) {
    throw new ValidationError('That date is not a billing cycle for this bill');
  }

  const created = new Date(createdAt);
  const createdKey = isoDate(
    created.getFullYear(),
    created.getMonth() + 1,
    created.getDate(),
  );
  if (dueDate < createdKey) {
    throw new ValidationError('That cycle predates the bill');
  }
}

/**
 * The dates a cycle's due date can move to: after its regular due date and
 * before the next one, so a bill's cycles never swap order or share a date.
 *
 * `min` is after `max` when there is no room to move, which takes a due day
 * change that put the next cycle on the following day.
 */
export function newDueDateBounds(
  cycleDueDate: string,
  bill: BillDueDays,
): { min: string; max: string } {
  const [year, month, day] = cycleDueDate.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextDay = Number(
    cycleDueDateFor(bill, nextYear, nextMonth).slice(8, 10),
  );

  // `Date` normalizes day 0 and day 32 across month boundaries.
  const min = new Date(year, month - 1, day + 1);
  const max = new Date(nextYear, nextMonth - 1, nextDay - 1);
  return {
    min: isoDate(min.getFullYear(), min.getMonth() + 1, min.getDate()),
    max: isoDate(max.getFullYear(), max.getMonth() + 1, max.getDate()),
  };
}

export function assertValidNewDueDate(
  newDueDate: string,
  cycleDueDate: string,
  bill: BillDueDays,
): void {
  const { min, max } = newDueDateBounds(cycleDueDate, bill);
  if (newDueDate < min || newDueDate > max) {
    throw new ValidationError(
      'The new due date must fall after the original and before the next one',
    );
  }
}

export function computeEligibleHistoricalCycles(
  bill: BillDueDays,
  existingInstances: Pick<BillInstance, 'dueDate'>[],
  today: Date,
  createdAt: Date,
): string[] {
  const paid = new Set(existingInstances.map(i => i.dueDate));
  const createdStr = isoDate(
    createdAt.getFullYear(),
    createdAt.getMonth() + 1,
    createdAt.getDate(),
  );
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth() + 1;

  const result: string[] = [];
  let year = createdAt.getFullYear();
  let month = createdAt.getMonth() + 1;

  while (year < todayYear || (year === todayYear && month <= todayMonth)) {
    const dateStr = cycleDueDateFor(bill, year, month);
    if (dateStr >= createdStr && !paid.has(dateStr)) {
      result.push(dateStr);
    }
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return result;
}

export function computeExtendedHistoricalCycle(
  bill: BillDueDays,
  existingInstances: Pick<BillInstance, 'dueDate'>[],
): string | null {
  if (existingInstances.length === 0) return null;
  const oldest = existingInstances.reduce((min, i) =>
    i.dueDate < min.dueDate ? i : min,
  );
  const [year, month] = oldest.dueDate.split('-').map(Number);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  return cycleDueDateFor(bill, prevYear, prevMonth);
}

/**
 * The first dates a new due day can start on.
 *
 * It has to start after every paid or skipped month. Changing the day of a
 * resolved month would move its due date away from its ledger row and make it
 * look unpaid. Unresolved months before the current one are left alone.
 */
export function firstDueDateBounds(
  resolvedDueDates: string[],
  today: Date,
  createdAt: Date,
): { min: string; max: string } {
  const candidates = [
    isoDate(today.getFullYear(), today.getMonth() + 1, 1),
    isoDate(
      createdAt.getFullYear(),
      createdAt.getMonth() + 1,
      createdAt.getDate(),
    ),
    ...resolvedDueDates.map(dueDate => `${shiftMonthKey(dueDate, 1)}-01`),
  ];
  const min = candidates.reduce((a, b) => (a > b ? a : b));
  const [year, month] = shiftMonthKey(min, 12).split('-').map(Number) as [
    number,
    number,
  ];
  return { min, max: isoDate(year, month, clampDayToMonth(31, year, month)) };
}

/**
 * The first date on the bill's newest due day when that is still ahead of the
 * cycle due on `cycleDueDate`, or `null` when the newest day already applies.
 */
export function scheduledDueDayStart(
  bill: BillDueDays,
  cycleDueDate: string,
): string | null {
  const lastOldMonth = bill.previousDueDays
    .map(previous => previous.lastMonth)
    .reduce((a, b) => (a > b ? a : b), '');
  if (lastOldMonth < cycleDueDate.slice(0, 7)) return null;

  const [year, month] = shiftMonthKey(lastOldMonth, 1)
    .split('-')
    .map(Number) as [number, number];
  return cycleDueDateFor(bill, year, month);
}

/** Whether `iso` is the last day of its month. */
export function isLastDayOfMonth(iso: string): boolean {
  const [year, month, day] = iso.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return day === clampDayToMonth(31, year, month);
}

export type DueDayChange = { dueDayOfMonth: number; firstDueDate: string };

export type DueDayChangePlan = {
  /** `YYYY-MM-01` of the first month on the new day. */
  startsOn: string;
  /** The month before that. Previous due days from here on are replaced. */
  lastOldMonth: string;
  /** The day to keep through `lastOldMonth`. */
  previousDay: number;
};

/**
 * Works out how to change a bill's due day from `firstDueDate` on while every
 * earlier month keeps the day it had.
 */
export function planDueDayChange(
  bill: BillDueDays,
  change: DueDayChange,
  resolvedDueDates: string[],
): DueDayChangePlan {
  const { dueDayOfMonth, firstDueDate } = change;
  const [year, month, day] = firstDueDate.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  if (clampDayToMonth(dueDayOfMonth, year, month) !== day) {
    throw new ValidationError('The next due date must fall on the new due day');
  }

  const startsOn = isoDate(year, month, 1);
  if (resolvedDueDates.some(dueDate => dueDate >= startsOn)) {
    throw new ValidationError(
      'That month is already paid or skipped. Pick a later due date.',
    );
  }

  const lastOldMonth = shiftMonthKey(firstDueDate, -1);
  return {
    startsOn,
    lastOldMonth,
    previousDay: dueDayFor(bill, lastOldMonth),
  };
}

export function msUntilNextMidnight(now: Date): number {
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return next.getTime() - now.getTime();
}
