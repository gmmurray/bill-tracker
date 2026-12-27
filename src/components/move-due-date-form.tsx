import * as React from 'react';
import { useForm } from 'react-hook-form';
import {
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog';
import { Button } from '#/components/ui/button';
import { Input } from '#/components/ui/input';
import { Label } from '#/components/ui/label';
import { newDueDateBounds } from '#/features/bills/bills-helpers';
import type { BillCycle } from '#/features/bills/bills-outlook';
import {
  useChangeDueDate,
  useResetDueDate,
} from '#/features/bills/bills-queries';
import { getErrorMessage } from '#/lib/utils';

type FormValues = { newDueDate: string; reason: string };

function formatDate(isoDate: string) {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Moves one cycle's due date. Rendered inside `PayCycleDialog`. */
export function MoveDueDateForm({
  cycle,
  onBack,
  onDone,
}: {
  cycle: BillCycle;
  onBack: () => void;
  onDone: () => void;
}) {
  const changeDueDate = useChangeDueDate();
  const resetDueDate = useResetDueDate();
  const [serverError, setServerError] = React.useState<string | null>(null);

  const { min, max } = newDueDateBounds(cycle.cycleDueDate, cycle.bill);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    defaultValues: {
      newDueDate: cycle.dueDateChange?.newDueDate ?? '',
      reason: cycle.dueDateChange?.reason ?? '',
    },
  });

  const busy = changeDueDate.isPending || resetDueDate.isPending;
  const target = { billId: cycle.bill.id, cycleDueDate: cycle.cycleDueDate };

  async function onSubmit(values: FormValues) {
    setServerError(null);
    try {
      await changeDueDate.mutateAsync({
        ...target,
        newDueDate: values.newDueDate,
        reason: values.reason.trim() || null,
      });
      onDone();
    } catch (err) {
      setServerError(getErrorMessage(err, 'Failed to move due date'));
    }
  }

  async function onReset() {
    setServerError(null);
    try {
      await resetDueDate.mutateAsync(target);
      onDone();
    } catch (err) {
      setServerError(getErrorMessage(err, 'Failed to restore due date'));
    }
  }

  const rangeMessage =
    min > max
      ? "This cycle can't move because the next one is due the day after it"
      : `Pick a date from ${formatDate(min)} to ${formatDate(max)}`;

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Move due date for {cycle.bill.name}</AlertDialogTitle>
        <AlertDialogDescription>
          Only the {formatDate(cycle.cycleDueDate)} cycle moves. Later due dates
          stay the same.
        </AlertDialogDescription>
      </AlertDialogHeader>

      <form
        id="move-due-date-form"
        // Our own range message replaces the browser's popup.
        noValidate
        onSubmit={handleSubmit(onSubmit)}
        className="flex flex-col gap-4 py-2"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="move-due-date">New due date</Label>
          <Input
            id="move-due-date"
            type="date"
            min={min}
            max={max}
            {...register('newDueDate', {
              required: 'New due date is required',
              validate: value => (value >= min && value <= max) || rangeMessage,
            })}
          />
          {errors.newDueDate && (
            <p className="text-xs text-red-500">{errors.newDueDate.message}</p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="move-due-date-reason">Reason (optional)</Label>
          <Input
            id="move-due-date-reason"
            maxLength={200}
            placeholder="Vendor gave an extension"
            {...register('reason')}
          />
        </div>

        {serverError && (
          <p className="text-sm text-red-500 rounded-md border border-red-200 bg-red-50 px-3 py-2">
            {serverError}
          </p>
        )}
      </form>

      <AlertDialogFooter className="flex-wrap">
        {cycle.dueDateChange && (
          <Button
            type="button"
            className="mr-auto"
            onClick={onReset}
            disabled={busy}
          >
            {resetDueDate.isPending ? 'Restoring...' : 'Restore original'}
          </Button>
        )}
        <Button type="button" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button
          variant="primary"
          type="submit"
          form="move-due-date-form"
          disabled={busy}
        >
          {changeDueDate.isPending ? 'Saving...' : 'Move due date'}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
