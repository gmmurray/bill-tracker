import type { BillInstance, DueDateChange } from '#/features/bills/bills-model';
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
  dueDayOfMonth: number,
  existingInstances: BillInstance[],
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
  const prevCycle = isoDate(
    prev.getFullYear(),
    prev.getMonth() + 1,
    clampDayToMonth(dueDayOfMonth, prev.getFullYear(), prev.getMonth() + 1),
  );
  const prevChange = dueDateChanges.find(c => c.cycleDueDate === prevCycle);
  if (prevChange && prevChange.newDueDate >= monthStart) {
    year = prev.getFullYear();
    month = prev.getMonth() + 1;
  }

  for (;;) {
    const day = clampDayToMonth(dueDayOfMonth, year, month);
    const dateStr = isoDate(year, month, day);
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

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Guards that a client-supplied `dueDate` names a real cycle of this bill.
 *
 * Every `dueDate` in the ledger must equal `clampDayToMonth(dueDayOfMonth, y, m)`
 * for some month — instances on any other date are invisible to state derivation
 * and show up as orphaned ledger rows. Cycles predating the bill are rejected for
 * the same reason the derivation walk skips them: the bill wasn't owed yet.
 */
export function assertCanonicalCycle(
  dueDate: string,
  dueDayOfMonth: number,
  createdAt: string,
): void {
  const [year, month, day] = dueDate.split('-').map(Number);
  if (!year || !month || !day) {
    throw new ValidationError('Invalid billing cycle date');
  }
  if (clampDayToMonth(dueDayOfMonth, year, month) !== day) {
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
 */
export function newDueDateBounds(
  cycleDueDate: string,
  dueDayOfMonth: number,
): { min: string; max: string } {
  const [year, month, day] = cycleDueDate.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextDay = clampDayToMonth(dueDayOfMonth, nextYear, nextMonth);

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
  dueDayOfMonth: number,
): void {
  const { min, max } = newDueDateBounds(cycleDueDate, dueDayOfMonth);
  if (newDueDate < min || newDueDate > max) {
    throw new ValidationError(
      'The new due date must fall after the original and before the next one',
    );
  }
}

export function computeEligibleHistoricalCycles(
  dueDayOfMonth: number,
  existingInstances: BillInstance[],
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
    const day = clampDayToMonth(dueDayOfMonth, year, month);
    const dateStr = isoDate(year, month, day);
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
  dueDayOfMonth: number,
  existingInstances: BillInstance[],
): string | null {
  if (existingInstances.length === 0) return null;
  const oldest = existingInstances.reduce((min, i) =>
    i.dueDate < min.dueDate ? i : min,
  );
  const [year, month] = oldest.dueDate.split('-').map(Number);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const day = clampDayToMonth(dueDayOfMonth, prevYear, prevMonth);
  return isoDate(prevYear, prevMonth, day);
}
export function msUntilNextMidnight(now: Date): number {
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return next.getTime() - now.getTime();
}
