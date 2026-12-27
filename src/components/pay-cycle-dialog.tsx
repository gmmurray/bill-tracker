import * as React from 'react';
import { useForm } from 'react-hook-form';
import { MoveDueDateForm } from '#/components/move-due-date-form';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog';
import { Button } from '#/components/ui/button';
import { Input } from '#/components/ui/input';
import { Label } from '#/components/ui/label';
import type { BillCycle } from '#/features/bills/bills-outlook';
import {
  useRecordBillPayment,
  useSkipBillCycle,
} from '#/features/bills/bills-queries';
import { getErrorMessage } from '#/lib/utils';

type FormValues = { amountDollars: string };

export function formatCycleDate(isoDate: string) {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Resolves one explicit cycle — by recording a payment, or by skipping it.
 *
 * The cycle comes from the row the user clicked, and is sent to the server
 * verbatim — nothing is inferred at confirm time. The predecessor recomputed
 * "nearest unpaid" from a partial client-side ledger, which could name a cycle
 * the server would not actually write.
 *
 * Skip lives here rather than on the row itself because this dialog already
 * states the full cycle date directly above its buttons. That satisfies the
 * app's rule that a cycle be named before it is acted on — a rule that matters
 * at least as much for skipping, which decides which obligation goes quiet.
 * Moving the due date is offered here for the same reason.
 */
export function PayCycleDialog({
  cycle,
  open,
  onOpenChange,
}: {
  cycle: BillCycle;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const recordPayment = useRecordBillPayment();
  const skipCycle = useSkipBillCycle();
  const [conflictError, setConflictError] = React.useState<string | null>(null);
  const [isMoving, setIsMoving] = React.useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    defaultValues: {
      amountDollars: (cycle.bill.amountExpected / 100).toFixed(2),
    },
  });

  React.useEffect(() => {
    if (open) {
      setConflictError(null);
      reset({ amountDollars: (cycle.bill.amountExpected / 100).toFixed(2) });
    }
  }, [open, cycle.bill.amountExpected, reset]);

  async function onSubmit(values: FormValues) {
    setConflictError(null);
    try {
      await recordPayment.mutateAsync({
        billId: cycle.bill.id,
        amountActual: Math.round(parseFloat(values.amountDollars) * 100),
        dueDate: cycle.cycleDueDate,
      });
      onOpenChange(false);
    } catch (err) {
      setConflictError(getErrorMessage(err, 'Failed to record payment'));
    }
  }

  /**
   * No nested confirm. The user is already inside a dialog naming the cycle,
   * no money moves, and the row that results offers `Unskip` in the same
   * place — a second gate would be friction bought with nothing.
   */
  async function onSkip() {
    setConflictError(null);
    try {
      await skipCycle.mutateAsync({
        billId: cycle.bill.id,
        dueDate: cycle.cycleDueDate,
      });
      onOpenChange(false);
    } catch (err) {
      setConflictError(getErrorMessage(err, 'Failed to skip cycle'));
    }
  }

  const scheduled = cycle.payByDate !== cycle.dueDate;
  const busy = isSubmitting || recordPayment.isPending || skipCycle.isPending;

  if (isMoving) {
    return (
      <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <MoveDueDateForm
            cycle={cycle}
            onBack={() => setIsMoving(false)}
            onDone={() => onOpenChange(false)}
          />
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          {/* Not "Mark … as paid": the title is asserted at the moment the
              user is choosing between two resolutions, so it can't name one
              of them. */}
          <AlertDialogTitle>{cycle.bill.name}</AlertDialogTitle>
          <AlertDialogDescription>
            One billing cycle. Record what you paid, or skip it.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <form
          id="pay-cycle-form"
          onSubmit={handleSubmit(onSubmit)}
          className="flex flex-col gap-4 py-2"
        >
          <div className="rounded-lg border border-chill-border bg-chill-bg px-4 py-3 flex flex-col gap-1 text-sm">
            <p className="text-chill-text-muted">
              Cycle:{' '}
              <span className="font-medium text-chill-text">
                {formatCycleDate(cycle.cycleDueDate)}
              </span>
            </p>
            {cycle.dueDateChange && (
              <p className="text-chill-text-muted">
                Due date moved to:{' '}
                <span className="font-medium text-chill-text">
                  {formatCycleDate(cycle.dueDate)}
                </span>
              </p>
            )}
            {scheduled && (
              <p className="text-chill-text-muted">
                Pay date:{' '}
                <span className="font-medium text-chill-text">
                  {formatCycleDate(cycle.payByDate)}
                </span>
              </p>
            )}
            <button
              type="button"
              className="self-start mt-1 text-chill-teal hover:underline cursor-pointer disabled:opacity-50"
              onClick={() => setIsMoving(true)}
              disabled={busy}
            >
              {cycle.dueDateChange ? 'Edit moved due date' : 'Move due date'}
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pay-cycle-amount">Amount paid</Label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-chill-text-muted text-sm pointer-events-none">
                $
              </span>
              <Input
                id="pay-cycle-amount"
                type="number"
                step="0.01"
                min="0.01"
                className="pl-7"
                {...register('amountDollars', {
                  required: 'Amount is required',
                  min: {
                    value: 0.01,
                    message: 'Amount must be greater than 0',
                  },
                })}
              />
            </div>
            {errors.amountDollars && (
              <p className="text-xs text-red-500">
                {errors.amountDollars.message}
              </p>
            )}
          </div>

          {conflictError && (
            <p className="text-sm text-red-500 rounded-md border border-red-200 bg-red-50 px-3 py-2">
              {conflictError}
            </p>
          )}
        </form>

        {/* `mr-auto` pins the alternative away from the Cancel/confirm pair,
            so the two resolutions read as a choice rather than as three
            equal buttons. `flex-wrap` keeps all three on a narrow phone. */}
        <AlertDialogFooter className="flex-wrap">
          <Button
            variant="default"
            type="button"
            className="mr-auto"
            onClick={onSkip}
            disabled={busy}
          >
            {skipCycle.isPending ? 'Skipping...' : 'Skip cycle'}
          </Button>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="pay"
            type="submit"
            form="pay-cycle-form"
            disabled={busy}
          >
            {isSubmitting || recordPayment.isPending
              ? 'Recording...'
              : 'Record payment'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
