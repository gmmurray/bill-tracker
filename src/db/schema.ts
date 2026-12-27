import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  unique,
} from 'drizzle-orm/sqlite-core';
import { BILL_CATEGORIES } from '#/features/bills/bills-constants';

const isoNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const paySchedules = sqliteTable(
  'pay_schedules',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    payDate: integer('pay_date').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').default(isoNow).notNull(),
    updatedAt: text('updated_at')
      .default(isoNow)
      .$onUpdate(() => new Date().toISOString())
      .notNull(),
  },
  table => [
    index('pay_schedules_user_id_idx').on(table.userId),
    index('pay_schedules_user_active_pay_date_idx').on(
      table.userId,
      table.isActive,
      table.payDate,
    ),
  ],
);

export const bills = sqliteTable(
  'bills',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    payScheduleId: text('pay_schedule_id').references(() => paySchedules.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    amountExpected: integer('amount_expected').notNull(),
    dueDayOfMonth: integer('due_day_of_month').notNull(),
    paymentUrl: text('payment_url'),
    isAutoPay: integer('is_auto_pay', { mode: 'boolean' })
      .notNull()
      .default(false),
    notes: text('notes'),
    category: text('category', { enum: BILL_CATEGORIES }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').default(isoNow).notNull(),
    updatedAt: text('updated_at')
      .default(isoNow)
      .$onUpdate(() => new Date().toISOString())
      .notNull(),
  },
  table => [
    index('bills_user_id_idx').on(table.userId),
    index('bills_user_active_due_day_idx').on(
      table.userId,
      table.isActive,
      table.dueDayOfMonth,
    ),
    index('bills_pay_schedule_id_idx').on(table.payScheduleId),
  ],
);

export const billInstances = sqliteTable(
  'bill_instances',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    billId: text('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),

    dueDate: text('due_date').notNull(),
    /**
     * Zero for a `SKIP`. Zero is arithmetically correct for every sum in the
     * app — a skipped cycle moved no money — so the money math stays right
     * without any summing site having to filter on `kind`.
     */
    amountActual: integer('amount_actual').notNull(),
    /**
     * How this cycle was resolved. `bill_instances` is a ledger of resolved
     * cycles, not of payments only: a row says *this cycle is finished, and
     * here is how*. `UNIQUE(bill_id, due_date)` below is what makes the two
     * resolutions mutually exclusive — one row per cycle, one resolution
     * per cycle.
     */
    kind: text('kind', { enum: ['PAYMENT', 'SKIP'] })
      .notNull()
      .default('PAYMENT'),
    paidAt: text('paid_at').notNull().default(isoNow),
    createdAt: text('created_at').default(isoNow).notNull(),
    updatedAt: text('updated_at')
      .default(isoNow)
      .$onUpdate(() => new Date().toISOString())
      .notNull(),
  },
  table => [
    unique('bill_instances_bill_id_due_date_unique').on(
      table.billId,
      table.dueDate,
    ),
    index('bill_instances_user_due_date_idx').on(table.userId, table.dueDate),
    index('bill_instances_user_bill_due_date_idx').on(
      table.userId,
      table.billId,
      table.dueDate,
    ),
  ],
);

/**
 * A one-time change to when a single cycle is due, e.g. a vendor extension.
 *
 * Stored because it is a fact nothing else can derive. It lives outside
 * `bill_instances` because that table only holds *resolved* cycles, and a
 * cycle whose due date moved is still owed.
 */
export const dueDateChanges = sqliteTable(
  'due_date_changes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    billId: text('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    /** The regular due date. Identifies the cycle, as in `bill_instances`. */
    cycleDueDate: text('cycle_due_date').notNull(),
    newDueDate: text('new_due_date').notNull(),
    reason: text('reason'),
    createdAt: text('created_at').default(isoNow).notNull(),
    updatedAt: text('updated_at')
      .default(isoNow)
      .$onUpdate(() => new Date().toISOString())
      .notNull(),
  },
  table => [
    unique('due_date_changes_bill_id_cycle_due_date_unique').on(
      table.billId,
      table.cycleDueDate,
    ),
    index('due_date_changes_user_id_idx').on(table.userId),
  ],
);

/**
 * The due day a bill had before its regular due day changed.
 *
 * `bills.dueDayOfMonth` always holds the newest day. Rows here say which day
 * applied up to and including `lastMonth`, so changing the day never rewrites
 * the dates of months that came before it. Bills whose day never changed have
 * no rows.
 */
export const previousDueDays = sqliteTable(
  'previous_due_days',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    billId: text('bill_id')
      .notNull()
      .references(() => bills.id, { onDelete: 'cascade' }),
    dueDayOfMonth: integer('due_day_of_month').notNull(),
    /** `YYYY-MM`, inclusive. */
    lastMonth: text('last_month').notNull(),
    createdAt: text('created_at').default(isoNow).notNull(),
  },
  table => [
    unique('previous_due_days_bill_id_last_month_unique').on(
      table.billId,
      table.lastMonth,
    ),
    index('previous_due_days_user_id_idx').on(table.userId),
  ],
);
