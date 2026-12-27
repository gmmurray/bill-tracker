/**
 * Bill outlook — the derivation behind the dashboard, banner, and actions drawer.
 *
 * One rule, applied per bill, with no global selection step:
 *
 *   cycleDueDate — a calendar occurrence of `dueDayOfMonth` (clamped). This is
 *                  the cycle's identity, and what the ledger records
 *   dueDate      — when it is actually due: `cycleDueDate` unless the user
 *                  moved this one cycle
 *   payByDate    — the latest occurrence of the bill's schedule `payDate`
 *                  at or before `dueDate`, or `dueDate` if the bill has no
 *                  active schedule or the due date was moved
 *   status       — `today` compared against those two dates
 *
 * The unit is a **bill-cycle**, not a bill. Each bill contributes one row per
 * cycle inside the horizon (this month + next month), so a bill that is settled
 * for August and owed for September shows up as both — settled and owed — rather
 * than collapsing into a single ambiguous "paid" state.
 *
 * Deliberately absent: any notion of a single "active schedule". Selecting one
 * winning schedule meant a bill could be masked entirely by an unrelated
 * schedule winning the race, and a schedule whose target cycle was missed could
 * hold the slot forever. Every bill now answers for itself, so nothing can be
 * hidden by something else's state.
 *
 * See docs/business-logic.md for the underlying domain rules.
 */

import { clampDayToMonth } from '#/features/bills/bills-helpers';
import type {
  BillInstance,
  BillWithSchedule,
  DueDateChange,
} from '#/features/bills/bills-model';

/** Where a cycle stands. Ordered by urgency. */
export type OutlookStatus =
  | 'OVERDUE'
  | 'DUE_NOW'
  | 'SCHEDULED'
  | 'PAID'
  | 'SKIPPED';

/** How a cycle was resolved, or `null` while it is still owed. */
export type CycleResolution = 'PAYMENT' | 'SKIP' | null;

/** Which section of the dashboard a cycle sorts into. */
export type OutlookBucket = 'OVERDUE' | 'DUE_NOW' | 'THIS_MONTH' | 'NEXT_MONTH';

export type BillCycle = {
  /** Stable list key. A bill+cycle pair is unique by construction. */
  key: string;
  bill: BillWithSchedule;
  /**
   * ISO date of the regular vendor deadline. Identifies the cycle, so always
   * use this one when recording against the ledger.
   */
  cycleDueDate: string;
  /** ISO date this cycle is actually due. Differs only when `dueDateChange` is set. */
  dueDate: string;
  dueDateChange: DueDateChange | null;
  /** ISO date the user intends to settle it. Equals `dueDate` when unscheduled. */
  payByDate: string;
  status: OutlookStatus;
  bucket: OutlookBucket;
  /**
   * Strictly "money moved" — a `PAYMENT` row exists. Use this for dollar
   * figures. For "is this cycle finished", use `isResolved`: a skipped cycle
   * is finished but was never paid, and conflating the two either resurfaces
   * skips as owed or inflates settled totals.
   */
  isPaid: boolean;
  isSkipped: boolean;
  /** Finished by either route — nothing further is owed for this cycle. */
  isResolved: boolean;
  /** The ledger row that resolved this cycle, when there is one. */
  instance: BillInstance | null;
  /**
   * `amountActual` when resolved, otherwise `amountExpected`. Cents.
   *
   * A skip stores `amountActual = 0`, so this yields zero for skipped cycles
   * without a branch — which is what keeps every downstream sum correct.
   */
  amountCents: number;
  /** Days past `dueDate`. Zero unless `status` is `OVERDUE`. */
  daysLate: number;
};

export type OutlookTotals = {
  count: number;
  cents: number;
};

export type BillOutlook = {
  /** Every cycle in the horizon, urgency-ordered. Never filtered. */
  cycles: BillCycle[];
  byBucket: Record<OutlookBucket, BillCycle[]>;
  /** Unresolved cycles only, per bucket. */
  totals: Record<OutlookBucket, OutlookTotals>;
  /** Everything still owed across the whole horizon. */
  owed: OutlookTotals;
  /** Cycles *paid* within the horizon. Skips are not counted here. */
  settled: OutlookTotals;
  /**
   * Cycles skipped within the horizon. `cents` is always zero — these are
   * tracked apart from `settled` so a surface can say "3 settled · 1 skipped"
   * rather than claiming four settled cycles, one of which moved no money.
   */
  skipped: OutlookTotals;
};

export const BUCKET_ORDER: OutlookBucket[] = [
  'OVERDUE',
  'DUE_NOW',
  'THIS_MONTH',
  'NEXT_MONTH',
];

/**
 * `THIS_MONTH` holds both settled cycles and ones not yet at their pay date, so
 * it can't claim to be "later" — by definition it contains the past.
 */
export const BUCKET_LABELS: Record<OutlookBucket, string> = {
  OVERDUE: 'Overdue',
  DUE_NOW: 'Pay now',
  THIS_MONTH: 'This month',
  NEXT_MONTH: 'Next month',
};

function toIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addMonths(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const zero = year * 12 + (month - 1) + delta;
  return { year: Math.floor(zero / 12), month: (zero % 12) + 1 };
}

/** Noon-anchored so DST transitions can't shift the calendar day. */
function parseIsoDate(iso: string): Date {
  return new Date(`${iso}T12:00:00`);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const ms = parseIsoDate(toIso).getTime() - parseIsoDate(fromIso).getTime();
  return Math.round(ms / 86_400_000);
}

export function toDateKey(date: Date): string {
  return toIsoDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/**
 * The latest occurrence of `payDate` at or before `cycleDueDate`.
 *
 * A pay-ahead schedule (pay the 15th, bill due the 1st) resolves to the *previous*
 * month's 15th — which is the whole point of the feature: the September 1 cycle is
 * settled during the August 15 session.
 */
export function computePayByDate(
  cycleDueDate: string,
  payDate: number | null,
): string {
  if (payDate === null) return cycleDueDate;

  const [year, month, day] = cycleDueDate.split('-').map(Number) as [
    number,
    number,
    number,
  ];

  const sameMonth = clampDayToMonth(payDate, year, month);
  if (sameMonth <= day) return toIsoDate(year, month, sameMonth);

  const prev = addMonths(year, month, -1);
  return toIsoDate(
    prev.year,
    prev.month,
    clampDayToMonth(payDate, prev.year, prev.month),
  );
}

/**
 * The resolution outranks the calendar, and that ordering is the whole point
 * of skipping: a skipped cycle whose due date has passed must not come back
 * as `OVERDUE`, or the skip accomplishes nothing.
 */
export function deriveCycleStatus(
  dueDate: string,
  payByDate: string,
  todayKey: string,
  resolution: CycleResolution,
): OutlookStatus {
  if (resolution === 'SKIP') return 'SKIPPED';
  if (resolution === 'PAYMENT') return 'PAID';
  if (todayKey > dueDate) return 'OVERDUE';
  if (todayKey >= payByDate) return 'DUE_NOW';
  return 'SCHEDULED';
}

function bucketFor(
  status: OutlookStatus,
  dueDate: string,
  todayYear: number,
  todayMonth: number,
): OutlookBucket {
  if (status === 'OVERDUE') return 'OVERDUE';
  if (status === 'DUE_NOW') return 'DUE_NOW';

  // `PAID` and `SKIPPED` fall through to the calendar-month buckets. That is
  // load-bearing rather than incidental: it is what keeps `THIS_MONTH` and
  // `NEXT_MONTH` free of anything actionable, which is the property that lets
  // the UI collapse them by default without hiding work.
  const [year, month] = dueDate.split('-').map(Number) as [number, number];
  return year === todayYear && month === todayMonth
    ? 'THIS_MONTH'
    : 'NEXT_MONTH';
}

/**
 * A bill's schedule pay date, or `null` when it has none that counts.
 *
 * Orphaned bills (schedule archived) derive as unscheduled — matching the
 * existing rule that an archived schedule behaves like no schedule at all.
 */
export function effectivePayDate(bill: BillWithSchedule): number | null {
  if (bill.payScheduleId === null) return null;
  if (bill.isOrphaned) return null;
  return bill.schedulePayDate;
}

/**
 * Cycles for one bill inside the horizon: this month's occurrence and next
 * month's. Cycles that predate `bill.createdAt` are skipped — the bill didn't
 * exist then, so it isn't owed for them.
 *
 * Last month's cycle joins them when its due date was moved into this month or
 * later. Without that, an extended bill would vanish at the month rollover
 * while still owed.
 */
export function cyclesForBill(
  bill: BillWithSchedule,
  instances: BillInstance[],
  today: Date,
): BillCycle[] {
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth() + 1;
  const todayKey = toDateKey(today);

  const createdAt = new Date(bill.createdAt);
  const createdKey = toDateKey(createdAt);

  const payDate = effectivePayDate(bill);
  const instanceByDueDate = new Map(instances.map(i => [i.dueDate, i]));

  const changeByCycle = new Map(
    bill.dueDateChanges.map(c => [c.cycleDueDate, c]),
  );
  const monthStart = toIsoDate(todayYear, todayMonth, 1);

  const result: BillCycle[] = [];

  for (const offset of [-1, 0, 1]) {
    const { year, month } = addMonths(todayYear, todayMonth, offset);
    const day = clampDayToMonth(bill.dueDayOfMonth, year, month);
    const cycleDueDate = toIsoDate(year, month, day);

    if (cycleDueDate < createdKey) continue;

    const dueDateChange = changeByCycle.get(cycleDueDate) ?? null;
    const dueDate = dueDateChange?.newDueDate ?? cycleDueDate;
    if (dueDate < monthStart) {
      // Only last month's cycle can land here.
      continue;
    }

    const instance = instanceByDueDate.get(cycleDueDate) ?? null;
    const resolution: CycleResolution = instance?.kind ?? null;
    // A moved date is one the user chose for this bill, so it stands in for the
    // schedule. Deriving a pay date from it could ask for payment before the
    // extension even starts.
    const payByDate = dueDateChange
      ? dueDate
      : computePayByDate(cycleDueDate, payDate);
    const status = deriveCycleStatus(dueDate, payByDate, todayKey, resolution);

    result.push({
      key: `${bill.id}:${cycleDueDate}`,
      bill,
      cycleDueDate,
      dueDate,
      dueDateChange,
      payByDate,
      status,
      bucket: bucketFor(status, dueDate, todayYear, todayMonth),
      isPaid: resolution === 'PAYMENT',
      isSkipped: resolution === 'SKIP',
      isResolved: instance !== null,
      instance,
      amountCents: instance?.amountActual ?? bill.amountExpected,
      daysLate: status === 'OVERDUE' ? daysBetween(dueDate, todayKey) : 0,
    });
  }

  return result;
}

const STATUS_RANK: Record<OutlookStatus, number> = {
  OVERDUE: 0,
  DUE_NOW: 1,
  SCHEDULED: 2,
  PAID: 3,
  SKIPPED: 4,
};

function compareCycles(a: BillCycle, b: BillCycle): number {
  if (a.bucket !== b.bucket) {
    return BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket);
  }
  // Overdue reads worst-first; everything else reads soonest-first.
  if (a.bucket === 'OVERDUE' && a.dueDate !== b.dueDate) {
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  // Resolved rows sink, whether they were paid or skipped.
  if (a.isResolved !== b.isResolved) return a.isResolved ? 1 : -1;
  if (a.payByDate !== b.payByDate) return a.payByDate < b.payByDate ? -1 : 1;
  if (a.dueDate !== b.dueDate) {
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  if (STATUS_RANK[a.status] !== STATUS_RANK[b.status]) {
    return STATUS_RANK[a.status] - STATUS_RANK[b.status];
  }
  return a.bill.name.localeCompare(b.bill.name);
}

function emptyTotals(): OutlookTotals {
  return { count: 0, cents: 0 };
}

/**
 * Builds the full outlook. Pure — no filtering is applied anywhere, so every
 * active bill is represented by every one of its in-horizon cycles.
 */
export function buildBillOutlook(
  bills: BillWithSchedule[],
  instancesByBillId: Map<string, BillInstance[]>,
  today: Date,
): BillOutlook {
  const cycles: BillCycle[] = [];
  for (const bill of bills) {
    cycles.push(
      ...cyclesForBill(bill, instancesByBillId.get(bill.id) ?? [], today),
    );
  }
  cycles.sort(compareCycles);

  const byBucket: Record<OutlookBucket, BillCycle[]> = {
    OVERDUE: [],
    DUE_NOW: [],
    THIS_MONTH: [],
    NEXT_MONTH: [],
  };
  const totals: Record<OutlookBucket, OutlookTotals> = {
    OVERDUE: emptyTotals(),
    DUE_NOW: emptyTotals(),
    THIS_MONTH: emptyTotals(),
    NEXT_MONTH: emptyTotals(),
  };
  const owed = emptyTotals();
  const settled = emptyTotals();
  const skipped = emptyTotals();

  for (const cycle of cycles) {
    byBucket[cycle.bucket].push(cycle);

    // Resolved either way means nothing is owed — but only a payment moved
    // money, so only a payment adds cents.
    if (cycle.isResolved) {
      if (cycle.isPaid) {
        settled.count += 1;
        settled.cents += cycle.amountCents;
      } else {
        skipped.count += 1;
      }
      continue;
    }

    totals[cycle.bucket].count += 1;
    totals[cycle.bucket].cents += cycle.amountCents;
    owed.count += 1;
    owed.cents += cycle.amountCents;
  }

  return { cycles, byBucket, totals, owed, settled, skipped };
}

/**
 * Cycles belonging to one schedule tab. `'all'` is the identity filter — it
 * exists so the caller never has to special-case the default tab.
 */
export function filterCyclesBySchedule(
  cycles: BillCycle[],
  scheduleId: 'all' | 'unassigned' | (string & {}),
): BillCycle[] {
  if (scheduleId === 'all') return cycles;
  if (scheduleId === 'unassigned') {
    return cycles.filter(
      c => c.bill.payScheduleId === null || c.bill.isOrphaned,
    );
  }
  return cycles.filter(
    c => c.bill.payScheduleId === scheduleId && !c.bill.isOrphaned,
  );
}

/** What the attention banner announces. Overdue outranks due-now. */
export function summarizeAttention(outlook: BillOutlook): {
  count: number;
  cents: number;
  tone: 'overdue' | 'due-now' | 'clear';
} {
  const overdue = outlook.totals.OVERDUE;
  const dueNow = outlook.totals.DUE_NOW;

  if (overdue.count > 0) {
    return {
      count: overdue.count + dueNow.count,
      cents: overdue.cents + dueNow.cents,
      tone: 'overdue',
    };
  }
  if (dueNow.count > 0) {
    return { count: dueNow.count, cents: dueNow.cents, tone: 'due-now' };
  }
  return { count: 0, cents: 0, tone: 'clear' };
}
