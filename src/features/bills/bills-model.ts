import { createInsertSchema } from 'drizzle-zod';
import { z } from 'zod';
import {
  type billInstances,
  bills,
  type dueDateChanges,
  type previousDueDays,
} from '#/db/schema';
import type { BillCategory } from './bills-constants';

export type Bill = typeof bills.$inferSelect;
export type BillInstance = typeof billInstances.$inferSelect;
export type DueDateChange = typeof dueDateChanges.$inferSelect;
export type PreviousDueDay = typeof previousDueDays.$inferSelect;

/**
 * Everything needed to know which day a bill is due in a given month. Date
 * logic takes this rather than a bare day, so no caller can forget that
 * earlier months may have had a different one.
 */
export type BillDueDays = Pick<Bill, 'dueDayOfMonth'> & {
  previousDueDays: Pick<PreviousDueDay, 'dueDayOfMonth' | 'lastMonth'>[];
};

export type PaymentHistoryRow = BillInstance & {
  billName: string;
  billCategory: BillCategory | null;
  billIsActive: boolean;
};

export type BillWithSchedule = Bill & {
  scheduleName: string | null;
  schedulePayDate: number | null;
  scheduleIsActive: boolean | null;
  isOrphaned: boolean;
  dueDateChanges: DueDateChange[];
  previousDueDays: PreviousDueDay[];
};

export type BillDetail = BillWithSchedule & {
  instances: BillInstance[];
  instancesTotal: number;
  allInstanceDueDates: string[];
};

export type BillListFilters = {
  scheduleId: 'all' | 'unassigned' | (string & {});
  manualOnly: boolean;
};

export const createBillSchema = createInsertSchema(bills)
  .pick({
    name: true,
    amountExpected: true,
    dueDayOfMonth: true,
    payScheduleId: true,
    paymentUrl: true,
    isAutoPay: true,
    notes: true,
    category: true,
  })
  .extend({
    name: z.string().min(1).max(100),
    amountExpected: z.number().int().min(1),
    dueDayOfMonth: z.number().int().min(1).max(31),
    payScheduleId: z.string().uuid().nullable().optional(),
    paymentUrl: z.string().url().nullable().optional(),
    // No default here: updateBillSchema inherits this field, and a default would
    // turn auto-pay off on every update that doesn't mention it.
    isAutoPay: z.boolean().optional(),
    notes: z.string().max(500).nullable().optional(),
  });

export const updateBillSchema = createBillSchema
  .omit({ dueDayOfMonth: true })
  .partial()
  .extend({
    id: z.string(),
    /**
     * The due day can't be overwritten on its own. A new day always comes with
     * the date it starts on, so earlier months keep the day they had.
     */
    dueDayChange: z
      .object({
        dueDayOfMonth: z.number().int().min(1).max(31),
        firstDueDate: z.iso.date(),
      })
      .optional(),
  });

export type CreateBillInput = z.infer<typeof createBillSchema>;
export type UpdateBillInput = z.infer<typeof updateBillSchema>;

export const logHistoricalPaymentSchema = z.object({
  billId: z.string().uuid(),
  dueDate: z.iso.date(),
  amountActual: z.number().int().positive(),
  paidAt: z.iso.datetime(),
});

export type LogHistoricalPaymentInput = z.infer<
  typeof logHistoricalPaymentSchema
>;

export const listBillsSchema = z.object({
  scheduleId: z
    .union([z.literal('all'), z.literal('unassigned'), z.uuid()])
    .optional(),
  manualOnly: z.boolean().optional(),
});

export const getBillDetailSchema = z.object({
  billId: z.uuid(),
  page: z.number().int().positive().optional(),
  pageSize: z.number().int().positive().optional(),
});

export const billIdSchema = z.object({
  billId: z.uuid(),
});

export const recordBillPaymentSchema = z.object({
  billId: z.uuid(),
  amountActual: z.number().int().positive(),
  /**
   * The exact cycle being settled. Omit to fall back to nearest-unresolved.
   * The server rejects dates that aren't a canonical cycle of the bill.
   */
  dueDate: z.iso.date().optional(),
});

/**
 * Skipping always names its cycle — there is no nearest-unresolved fallback.
 * Inferring which cycle to *silence* is a worse bet than inferring which to
 * pay, and every surface that can skip renders one row per cycle, so the
 * cycle is never actually unknown.
 */
export const skipBillCycleSchema = z.object({
  billId: z.uuid(),
  dueDate: z.iso.date(),
});

export type SkipBillCycleInput = z.infer<typeof skipBillCycleSchema>;

export const changeDueDateSchema = z.object({
  billId: z.uuid(),
  /** The cycle's regular due date, not the date it currently shows. */
  cycleDueDate: z.iso.date(),
  newDueDate: z.iso.date(),
  reason: z.string().trim().max(200).nullable(),
});

export type ChangeDueDateInput = z.infer<typeof changeDueDateSchema>;

export const resetDueDateSchema = changeDueDateSchema.pick({
  billId: true,
  cycleDueDate: true,
});

export type ResetDueDateInput = z.infer<typeof resetDueDateSchema>;

export const updateBillInstanceSchema = z.object({
  instanceId: z.uuid(),
  amountActual: z.number().int().positive(),
});

export const instanceIdSchema = z.object({
  instanceId: z.uuid(),
});

export const bulkAssignBillsSchema = z.object({
  scheduleId: z.uuid().nullable(),
  billIds: z.array(z.uuid()).min(1).max(200),
});

export type BulkAssignBillsInput = z.infer<typeof bulkAssignBillsSchema>;

export const listPaymentHistorySchema = z.object({
  page: z.number().int().positive().optional(),
  pageSize: z.number().int().positive().optional(),
});

export type ListPaymentHistoryInput = z.infer<typeof listPaymentHistorySchema>;
