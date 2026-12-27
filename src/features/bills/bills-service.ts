import { createServerFn } from '@tanstack/react-start';
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import { type Database, getDb } from '#/db/client';
import {
  billInstances,
  bills,
  dueDateChanges,
  paySchedules,
  previousDueDays,
} from '#/db/schema';
import { getAuthUserId, requireAuth } from '#/features/auth/auth-service';
import { ConflictError, NotFoundError } from '#/lib/errors';
import {
  assertCanonicalCycle,
  assertValidNewDueDate,
  computeNearestUnresolvedDueDate,
  type DueDayChange,
  planDueDayChange,
} from './bills-helpers';
import {
  type Bill,
  type BillInstance,
  billIdSchema,
  bulkAssignBillsSchema,
  changeDueDateSchema,
  createBillSchema,
  type DueDateChange,
  getBillDetailSchema,
  instanceIdSchema,
  listBillsSchema,
  listPaymentHistorySchema,
  logHistoricalPaymentSchema,
  type PreviousDueDay,
  recordBillPaymentSchema,
  resetDueDateSchema,
  skipBillCycleSchema,
  updateBillInstanceSchema,
  updateBillSchema,
} from './bills-model';

async function getBillById(
  db: Database,
  userId: string,
  billId: string,
): Promise<(Bill & { previousDueDays: PreviousDueDay[] }) | undefined> {
  const [bill] = await db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.id, billId),
        eq(bills.userId, userId),
        eq(bills.isActive, true),
      ),
    );
  if (!bill) return undefined;

  const previous = await db
    .select()
    .from(previousDueDays)
    .where(eq(previousDueDays.billId, billId));
  return { ...bill, previousDueDays: previous };
}

async function getBillInstancesByBillId(
  db: Database,
  billId: string,
  page: number,
  pageSize: number,
): Promise<{ instances: BillInstance[]; total: number }> {
  const offset = (page - 1) * pageSize;
  const [instances, countResult] = await Promise.all([
    db
      .select()
      .from(billInstances)
      .where(eq(billInstances.billId, billId))
      .orderBy(desc(billInstances.dueDate))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ total: sql<number>`cast(count(*) as integer)` })
      .from(billInstances)
      .where(eq(billInstances.billId, billId)),
  ]);
  return { instances, total: countResult[0]?.total ?? 0 };
}

function getDueDateChangesByBillId(
  db: Database,
  billId: string,
): Promise<DueDateChange[]> {
  return db
    .select()
    .from(dueDateChanges)
    .where(eq(dueDateChanges.billId, billId));
}

function groupByBillId<T extends { billId: string }>(
  rows: T[],
): Map<string, T[]> {
  const byBillId = new Map<string, T[]>();
  for (const row of rows) {
    const existing = byBillId.get(row.billId);
    if (existing) existing.push(row);
    else byBillId.set(row.billId, [row]);
  }
  return byBillId;
}

export const listBills = createServerFn({ method: 'GET' })
  .validator(listBillsSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });

    const db = getDb();

    const conditions = [eq(bills.userId, userId), eq(bills.isActive, true)];

    if (data.scheduleId && data.scheduleId !== 'all') {
      if (data.scheduleId === 'unassigned') {
        conditions.push(isNull(bills.payScheduleId));
      } else {
        conditions.push(eq(bills.payScheduleId, data.scheduleId));
      }
    }

    if (data.manualOnly) {
      conditions.push(eq(bills.isAutoPay, false));
    }

    const billsQuery = db
      .select({
        ...getTableColumns(bills),
        scheduleName: paySchedules.name,
        schedulePayDate: paySchedules.payDate,
        scheduleIsActive: paySchedules.isActive,
      })
      .from(bills)
      .leftJoin(paySchedules, eq(bills.payScheduleId, paySchedules.id))
      .where(and(...conditions))
      .orderBy(asc(bills.dueDayOfMonth));

    const [rows, changes, previousDays] = await Promise.all([
      billsQuery,
      db.select().from(dueDateChanges).where(eq(dueDateChanges.userId, userId)),
      db
        .select()
        .from(previousDueDays)
        .where(eq(previousDueDays.userId, userId)),
    ]);

    // Both travel with the bill rather than as their own queries, so no
    // surface can derive a cycle before it knows when that cycle is due.
    const changesByBillId = groupByBillId(changes);
    const previousDaysByBillId = groupByBillId(previousDays);

    return rows.map(row => ({
      ...row,
      dueDateChanges: changesByBillId.get(row.id) ?? [],
      previousDueDays: previousDaysByBillId.get(row.id) ?? [],
      isOrphaned: row.payScheduleId !== null && row.scheduleIsActive === false,
    }));
  });

export const getBillDetail = createServerFn({ method: 'GET' })
  .validator(getBillDetailSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });

    const db = getDb();

    const bill = await getBillById(db, userId, data.billId);
    if (!bill) throw new NotFoundError('Bill not found');

    const page = data.page ?? 1;
    const pageSize = data.pageSize ?? 20;
    const [{ instances, total }, scheduleRows, allDueDateRows, changes] =
      await Promise.all([
        getBillInstancesByBillId(db, data.billId, page, pageSize),
        bill.payScheduleId
          ? db
              .select()
              .from(paySchedules)
              .where(eq(paySchedules.id, bill.payScheduleId))
          : Promise.resolve([]),
        db
          .select({ dueDate: billInstances.dueDate })
          .from(billInstances)
          .where(eq(billInstances.billId, data.billId)),
        getDueDateChangesByBillId(db, data.billId),
      ]);

    const schedule = scheduleRows[0] ?? null;

    return {
      ...bill,
      scheduleName: schedule?.name ?? null,
      schedulePayDate: schedule?.payDate ?? null,
      scheduleIsActive: schedule?.isActive ?? null,
      isOrphaned: bill.payScheduleId !== null && schedule?.isActive === false,
      dueDateChanges: changes,
      instances,
      instancesTotal: total,
      allInstanceDueDates: allDueDateRows.map(r => r.dueDate),
    };
  });

export const getArchivedBills = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { userId } = await requireAuth({ data: {} });

    const db = getDb();
    return db
      .select()
      .from(bills)
      .where(and(eq(bills.userId, userId), eq(bills.isActive, false)))
      .orderBy(asc(bills.name));
  },
);

export const getArchivedBillsCount = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { userId } = await requireAuth({ data: {} });

    const db = getDb();
    const [result] = await db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(bills)
      .where(and(eq(bills.userId, userId), eq(bills.isActive, false)));

    return { count: result?.count ?? 0 };
  },
);

export const createBill = createServerFn({ method: 'POST' })
  .validator(createBillSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();

    const db = getDb();

    const [created] = await db
      .insert(bills)
      .values({
        id: crypto.randomUUID(),
        userId,
        name: data.name,
        amountExpected: data.amountExpected,
        dueDayOfMonth: data.dueDayOfMonth,
        payScheduleId: data.payScheduleId ?? null,
        paymentUrl: data.paymentUrl ?? null,
        isAutoPay: data.isAutoPay ?? false,
        notes: data.notes ?? null,
        category: data.category ?? null,
      })
      .returning();

    if (!created) throw new Error('Failed to insert bill');
    return created;
  });

export const updateBill = createServerFn({ method: 'POST' })
  .validator(updateBillSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();

    const { id, dueDayChange, ...updateFields } = data;

    const setValues = Object.fromEntries(
      Object.entries(updateFields).filter(([, v]) => v !== undefined),
    ) as Partial<typeof bills.$inferInsert>;

    const db = getDb();

    if (dueDayChange) {
      return changeDueDay(db, userId, id, dueDayChange, setValues);
    }

    const [updated] = await db
      .update(bills)
      .set(setValues)
      .where(and(eq(bills.id, id), eq(bills.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundError('Bill not found');
    return updated;
  });

/**
 * Changes a bill's regular due day from one month on, along with any other
 * edited fields. Runs as one batch: a new day saved without the previous one
 * would rewrite the due dates of every past cycle.
 */
async function changeDueDay(
  db: Database,
  userId: string,
  billId: string,
  change: DueDayChange,
  otherFields: Partial<typeof bills.$inferInsert>,
): Promise<Bill> {
  const bill = await getBillById(db, userId, billId);
  if (!bill) throw new NotFoundError('Bill not found');

  const resolved = await db
    .select({ dueDate: billInstances.dueDate })
    .from(billInstances)
    .where(eq(billInstances.billId, billId));
  const plan = planDueDayChange(
    bill,
    change,
    resolved.map(r => r.dueDate),
  );

  const [updatedRows] = await db.batch([
    db
      .update(bills)
      .set({ ...otherFields, dueDayOfMonth: change.dueDayOfMonth })
      .where(and(eq(bills.id, billId), eq(bills.userId, userId)))
      .returning(),
    db
      .delete(previousDueDays)
      .where(
        and(
          eq(previousDueDays.billId, billId),
          gte(previousDueDays.lastMonth, plan.lastOldMonth),
        ),
      ),
    db.insert(previousDueDays).values({
      id: crypto.randomUUID(),
      userId,
      billId,
      dueDayOfMonth: plan.previousDay,
      lastMonth: plan.lastOldMonth,
    }),
    // One-time moves from here on belong to due dates that no longer exist.
    db
      .delete(dueDateChanges)
      .where(
        and(
          eq(dueDateChanges.billId, billId),
          gte(dueDateChanges.cycleDueDate, plan.startsOn),
        ),
      ),
  ]);

  const [updated] = updatedRows;
  if (!updated) throw new NotFoundError('Bill not found');
  return updated;
}

export const archiveBill = createServerFn({ method: 'POST' })
  .validator(billIdSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();

    const db = getDb();
    await db
      .update(bills)
      .set({ isActive: false })
      .where(and(eq(bills.id, data.billId), eq(bills.userId, userId)));
  });

export const restoreBill = createServerFn({ method: 'POST' })
  .validator(billIdSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();

    const db = getDb();
    await db
      .update(bills)
      .set({ isActive: true })
      .where(and(eq(bills.id, data.billId), eq(bills.userId, userId)));
  });

/**
 * The ledger window the client derives state from: the two previous months, the
 * current one, and the next.
 *
 * A cycle whose due date moved can stay on the dashboard into the month after
 * its own, so the previous month is part of what gets derived. The month before
 * that is slack: this window uses the server's clock, which can roll into a new
 * month hours before the user's does.
 *
 * Next month is not optional. Pay-ahead writes instances with future `dueDate`s
 * (settling September's cycle during the August session), and every client-side
 * derivation — including the Pay dialog's "Applying to:" line — treats a missing
 * instance as unpaid. Omitting next month made the client believe a settled
 * cycle was still owed while the server, which reads the full ledger, disagreed.
 */
export const listRecentInstances = createServerFn({
  method: 'GET',
}).handler(async () => {
  const { userId } = await requireAuth({ data: {} });
  const db = getDb();

  const now = new Date();
  const monthPrefixes = [-2, -1, 0, 1].map(offset => {
    const zero = now.getFullYear() * 12 + now.getMonth() + offset;
    const year = Math.floor(zero / 12);
    const month = (zero % 12) + 1;
    return `${year}-${String(month).padStart(2, '0')}-%`;
  });

  return db
    .select(getTableColumns(billInstances))
    .from(billInstances)
    .innerJoin(bills, eq(billInstances.billId, bills.id))
    .where(
      and(
        eq(bills.userId, userId),
        or(...monthPrefixes.map(prefix => like(billInstances.dueDate, prefix))),
      ),
    );
});

export const recordBillPayment = createServerFn({ method: 'POST' })
  .validator(recordBillPaymentSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    const bill = await getBillById(db, userId, data.billId);
    if (!bill) throw new NotFoundError('Bill not found');

    // The caller may name the exact cycle it is settling. The dashboard does —
    // it renders one row per cycle, so the row the user clicked *is* the cycle
    // to record, with no inference. Callers that omit it fall back to
    // nearest-unresolved, which is what the older surfaces rely on.
    let dueDate: string;
    if (data.dueDate) {
      assertCanonicalCycle(data.dueDate, bill, bill.createdAt);
      dueDate = data.dueDate;
    } else {
      const [existingInstances, changes] = await Promise.all([
        db
          .select()
          .from(billInstances)
          .where(eq(billInstances.billId, data.billId)),
        getDueDateChangesByBillId(db, data.billId),
      ]);

      dueDate = computeNearestUnresolvedDueDate(
        bill,
        existingInstances,
        new Date(),
        new Date(bill.createdAt),
        changes,
      );
    }

    try {
      const [created] = await db
        .insert(billInstances)
        .values({
          id: crypto.randomUUID(),
          userId,
          billId: data.billId,
          dueDate,
          amountActual: data.amountActual,
          paidAt: new Date().toISOString(),
        })
        .returning();

      if (!created) throw new Error('Failed to insert bill instance');
      return created;
    } catch (err) {
      if (err instanceof Error && /unique/i.test(err.message)) {
        throw await cycleConflictError(db, data.billId, dueDate);
      }
      throw err;
    }
  });

/**
 * Words the `UNIQUE(bill_id, due_date)` violation by what actually occupies
 * the cycle. Only runs on a path that has already failed, so the extra read
 * costs nothing in the normal case — and "a payment already exists" would be
 * a plain lie when the blocker is a skip.
 */
async function cycleConflictError(
  db: Database,
  billId: string,
  dueDate: string,
): Promise<ConflictError> {
  const [existing] = await db
    .select({ kind: billInstances.kind })
    .from(billInstances)
    .where(
      and(eq(billInstances.billId, billId), eq(billInstances.dueDate, dueDate)),
    );

  return existing?.kind === 'SKIP'
    ? new ConflictError('This cycle is marked skipped. Unskip it first.')
    : new ConflictError('A payment for this billing cycle already exists');
}

/**
 * Resolves a cycle without money changing hands.
 *
 * Writes a real ledger row rather than a flag: `bill_instances` records how a
 * cycle was resolved, and the unique constraint is what guarantees a cycle
 * cannot be both paid and skipped. Undoing this is a plain delete — see
 * `unskipCycle` — which is why no undo state is stored anywhere.
 */
export const skipBillCycle = createServerFn({ method: 'POST' })
  .validator(skipBillCycleSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    const bill = await getBillById(db, userId, data.billId);
    if (!bill) throw new NotFoundError('Bill not found');

    assertCanonicalCycle(data.dueDate, bill, bill.createdAt);

    try {
      const [created] = await db
        .insert(billInstances)
        .values({
          id: crypto.randomUUID(),
          userId,
          billId: data.billId,
          dueDate: data.dueDate,
          amountActual: 0,
          kind: 'SKIP',
          paidAt: new Date().toISOString(),
        })
        .returning();

      if (!created) throw new Error('Failed to insert skip');
      return created;
    } catch (err) {
      if (err instanceof Error && /unique/i.test(err.message)) {
        throw await cycleConflictError(db, data.billId, data.dueDate);
      }
      throw err;
    }
  });

/**
 * Removes a skip, returning the cycle to whatever it derives to.
 *
 * `kind = 'SKIP'` is part of the predicate, not an assumption: a stale client
 * pressing "Unskip" on a row that has since become a payment must not be able
 * to delete that payment.
 */
export const unskipCycle = createServerFn({ method: 'POST' })
  .validator(instanceIdSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    const deleted = await db
      .delete(billInstances)
      .where(
        and(
          eq(billInstances.id, data.instanceId),
          eq(billInstances.userId, userId),
          eq(billInstances.kind, 'SKIP'),
        ),
      )
      .returning({ id: billInstances.id });

    if (deleted.length === 0) {
      throw new NotFoundError('Skipped cycle not found');
    }
  });

/**
 * Moves one cycle's due date. The bill's regular due day, the cycle's identity
 * in the ledger, and every other cycle are untouched.
 */
export const changeDueDate = createServerFn({ method: 'POST' })
  .validator(changeDueDateSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    const bill = await getBillById(db, userId, data.billId);
    if (!bill) throw new NotFoundError('Bill not found');

    assertCanonicalCycle(data.cycleDueDate, bill, bill.createdAt);
    assertValidNewDueDate(data.newDueDate, data.cycleDueDate, bill);

    const [resolved] = await db
      .select({ id: billInstances.id })
      .from(billInstances)
      .where(
        and(
          eq(billInstances.billId, data.billId),
          eq(billInstances.dueDate, data.cycleDueDate),
        ),
      );
    if (resolved) {
      throw new ConflictError('This cycle is already paid or skipped');
    }

    const reason = data.reason || null;
    const [saved] = await db
      .insert(dueDateChanges)
      .values({
        id: crypto.randomUUID(),
        userId,
        billId: data.billId,
        cycleDueDate: data.cycleDueDate,
        newDueDate: data.newDueDate,
        reason,
      })
      .onConflictDoUpdate({
        target: [dueDateChanges.billId, dueDateChanges.cycleDueDate],
        set: {
          newDueDate: data.newDueDate,
          reason,
          updatedAt: new Date().toISOString(),
        },
      })
      .returning();

    if (!saved) throw new Error('Failed to save due date change');
    return saved;
  });

/** Returns a cycle to its regular due date. Safe to repeat. */
export const resetDueDate = createServerFn({ method: 'POST' })
  .validator(resetDueDateSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    await db
      .delete(dueDateChanges)
      .where(
        and(
          eq(dueDateChanges.billId, data.billId),
          eq(dueDateChanges.cycleDueDate, data.cycleDueDate),
          eq(dueDateChanges.userId, userId),
        ),
      );
  });

export const updateBillInstance = createServerFn({ method: 'POST' })
  .validator(updateBillInstanceSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    // `kind = 'PAYMENT'` is a guard, not a filter: a skip has no amount to
    // edit, and no row coming back is already handled as a 404 below.
    const [updated] = await db
      .update(billInstances)
      .set({ amountActual: data.amountActual })
      .where(
        and(
          eq(billInstances.id, data.instanceId),
          eq(billInstances.userId, userId),
          eq(billInstances.kind, 'PAYMENT'),
        ),
      )
      .returning();

    if (!updated) throw new NotFoundError('Bill instance not found');
    return updated;
  });

export const deleteBillInstance = createServerFn({ method: 'POST' })
  .validator(instanceIdSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    // Mirrors the guard on `unskipCycle`: deleting a payment and undoing a
    // skip are different acts with different consequences, and neither
    // endpoint should be able to perform the other's.
    await db
      .delete(billInstances)
      .where(
        and(
          eq(billInstances.id, data.instanceId),
          eq(billInstances.userId, userId),
          eq(billInstances.kind, 'PAYMENT'),
        ),
      );
  });

export const logHistoricalPayment = createServerFn({ method: 'POST' })
  .validator(logHistoricalPaymentSchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });

    const db = getDb();

    const bill = await getBillById(db, userId, data.billId);
    if (!bill) throw new NotFoundError('Bill not found');

    try {
      const [created] = await db
        .insert(billInstances)
        .values({
          id: crypto.randomUUID(),
          userId,
          billId: data.billId,
          dueDate: data.dueDate,
          amountActual: data.amountActual,
          paidAt: data.paidAt,
        })
        .returning();

      if (!created) throw new Error('Failed to insert bill instance');
      return created;
    } catch (err) {
      if (err instanceof Error && /unique/i.test(err.message)) {
        throw new ConflictError(
          'A payment for this billing cycle already exists',
        );
      }
      throw err;
    }
  });

export const deleteBill = createServerFn({ method: 'POST' })
  .validator(billIdSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();
    const db = getDb();

    await db
      .delete(bills)
      .where(and(eq(bills.id, data.billId), eq(bills.userId, userId)));
  });

/**
 * A chronological ledger of every payment recorded, across all bills. Scoped
 * on `billInstances.userId` directly (not the `bills` join) and deliberately
 * does not filter on `bills.isActive` — archiving a bill must not erase its
 * payment history.
 */
export const listPaymentHistory = createServerFn({ method: 'GET' })
  .validator(listPaymentHistorySchema)
  .handler(async ({ data }) => {
    const { userId } = await requireAuth({ data: {} });
    const db = getDb();

    const page = data.page ?? 1;
    const pageSize = data.pageSize ?? 25;
    const offset = (page - 1) * pageSize;

    const [rows, countResult] = await Promise.all([
      db
        .select({
          ...getTableColumns(billInstances),
          billName: bills.name,
          billCategory: bills.category,
          billIsActive: bills.isActive,
        })
        .from(billInstances)
        .innerJoin(bills, eq(billInstances.billId, bills.id))
        .where(eq(billInstances.userId, userId))
        .orderBy(
          desc(billInstances.paidAt),
          desc(billInstances.dueDate),
          desc(billInstances.id),
        )
        .limit(pageSize)
        .offset(offset),
      // Both totals in one pass. The page's subtitle is a claim about the
      // whole table, so the skip count has to be a real aggregate — deriving
      // it from the fetched page would be the exact "totals that would be
      // lies" failure the page spec warns about.
      db
        .select({
          total: sql<number>`cast(count(*) as integer)`,
          skipped: sql<number>`cast(sum(case when ${billInstances.kind} = 'SKIP' then 1 else 0 end) as integer)`,
        })
        .from(billInstances)
        .innerJoin(bills, eq(billInstances.billId, bills.id))
        .where(eq(billInstances.userId, userId)),
    ]);

    return {
      rows,
      total: countResult[0]?.total ?? 0,
      skippedTotal: countResult[0]?.skipped ?? 0,
    };
  });

export const bulkAssignBills = createServerFn({ method: 'POST' })
  .validator(bulkAssignBillsSchema)
  .handler(async ({ data }) => {
    const userId = await getAuthUserId();
    const db = getDb();

    if (data.scheduleId !== null) {
      const [schedule] = await db
        .select({ id: paySchedules.id })
        .from(paySchedules)
        .where(
          and(
            eq(paySchedules.id, data.scheduleId),
            eq(paySchedules.userId, userId),
            eq(paySchedules.isActive, true),
          ),
        );
      if (!schedule) throw new NotFoundError('Pay schedule not found');
    }

    const updated = await db
      .update(bills)
      .set({ payScheduleId: data.scheduleId })
      .where(and(inArray(bills.id, data.billIds), eq(bills.userId, userId)))
      .returning({ id: bills.id });

    return { updatedCount: updated.length };
  });
