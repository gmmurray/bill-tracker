import { Checkbox } from '#/components/ui/checkbox';
import { Input } from '#/components/ui/input';
import { Label } from '#/components/ui/label';
import {
  computeNearestUnresolvedDueDate,
  type DueDayChange,
  dueDayFor,
  firstDueDateBounds,
  formatOrdinal,
  isLastDayOfMonth,
  scheduledDueDayStart,
} from '#/features/bills/bills-helpers';
import type { BillDetail } from '#/features/bills/bills-model';

export type NextDueDateValue = {
  date: string;
  /** Repeat on the last day of the month rather than on `date`'s day. */
  everyLastDay: boolean;
};

function formatDate(isoDate: string) {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

/** A 31st already reads as the last day, so only shorter months need to ask. */
function needsLastDayChoice(date: string) {
  return date !== '' && isLastDayOfMonth(date) && !date.endsWith('-31');
}

/** The bill's next regular due date, which is what the picker opens on. */
export function currentNextDueDate(
  bill: BillDetail,
  today: Date,
): NextDueDateValue {
  const date = computeNearestUnresolvedDueDate(
    bill,
    bill.allInstanceDueDates.map(dueDate => ({ dueDate })),
    today,
    new Date(bill.createdAt),
    bill.dueDateChanges,
  );
  return {
    date,
    everyLastDay:
      needsLastDayChoice(date) && dueDayFor(bill, date.slice(0, 7)) === 31,
  };
}

/** What the picked date means for the bill, or `null` if nothing changed. */
export function toDueDayChange(
  value: NextDueDateValue,
  current: NextDueDateValue,
): DueDayChange | null {
  if (
    value.date === current.date &&
    value.everyLastDay === current.everyLastDay
  ) {
    return null;
  }
  return {
    firstDueDate: value.date,
    dueDayOfMonth: value.everyLastDay ? 31 : Number(value.date.slice(8, 10)),
  };
}

export function validateNextDueDate(
  value: NextDueDateValue,
  bill: BillDetail,
  today: Date,
): string | true {
  if (!value.date) return 'Next due date is required';
  if (!toDueDayChange(value, currentNextDueDate(bill, today))) return true;

  const { min, max } = firstDueDateBounds(
    bill.allInstanceDueDates,
    today,
    new Date(bill.createdAt),
  );
  return (
    (value.date >= min && value.date <= max) ||
    `Pick a date from ${formatDate(min)} to ${formatDate(max)}`
  );
}

function repeatLabel(day: number) {
  if (day === 31) return 'the last day of each month';
  if (day > 28) {
    return `the ${formatOrdinal(day)} of each month, or the last day of shorter months`;
  }
  return `the ${formatOrdinal(day)} of each month`;
}

function describe(
  value: NextDueDateValue,
  current: NextDueDateValue,
  bill: BillDetail,
): string {
  const move = bill.dueDateChanges.find(c => c.cycleDueDate === current.date);
  const change = toDueDayChange(value, current);

  if (!change) {
    const day = dueDayFor(bill, current.date.slice(0, 7));
    const parts = [`Due ${repeatLabel(day)}.`];
    const startsOn = scheduledDueDayStart(bill, current.date);
    if (startsOn) {
      parts.push(
        `Changes to ${repeatLabel(bill.dueDayOfMonth)} starting ${formatDate(startsOn)}.`,
      );
    }
    if (move) {
      parts.push(`This one was moved to ${formatDate(move.newDueDate)}.`);
    }
    return parts.join(' ');
  }

  const parts = [
    `Due ${repeatLabel(change.dueDayOfMonth)}, starting ${formatDate(change.firstDueDate)}.`,
  ];
  if (current.date.slice(0, 7) < change.firstDueDate.slice(0, 7)) {
    parts.push(
      `The one due ${formatDate(move?.newDueDate ?? current.date)} doesn't change.`,
    );
  } else if (move) {
    parts.push(
      `This replaces the one-time move to ${formatDate(move.newDueDate)}.`,
    );
  }
  return parts.join(' ');
}

/**
 * Edits a bill's regular due day by picking its next due date.
 *
 * A bare day number can't say which month the new day starts in, and guessing
 * makes already-settled months look overdue. A date answers both at once.
 */
export function NextDueDateField({
  bill,
  today,
  value,
  onChange,
  error,
}: {
  bill: BillDetail;
  today: Date;
  value: NextDueDateValue;
  onChange: (value: NextDueDateValue) => void;
  error?: string;
}) {
  const current = currentNextDueDate(bill, today);
  const { min, max } = firstDueDateBounds(
    bill.allInstanceDueDates,
    today,
    new Date(bill.createdAt),
  );

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="bill-next-due-date">Next due date</Label>
      <Input
        id="bill-next-due-date"
        type="date"
        // A moved bill's current date can sit before `min`. It has to stay
        // valid, or the browser blocks saving unrelated edits.
        min={current.date < min ? current.date : min}
        max={max}
        value={value.date}
        onChange={e => {
          const date = e.target.value;
          onChange(
            date === current.date ? current : { date, everyLastDay: false },
          );
        }}
      />
      {needsLastDayChoice(value.date) && (
        <div className="flex items-center gap-2 py-1">
          <Checkbox
            id="bill-every-last-day"
            checked={value.everyLastDay}
            onCheckedChange={checked =>
              onChange({ ...value, everyLastDay: checked === true })
            }
          />
          <Label htmlFor="bill-every-last-day">Last day of every month</Label>
        </div>
      )}
      {error ? (
        <p className="text-xs text-red-500">{error}</p>
      ) : (
        value.date && (
          <p className="text-xs text-chill-text-muted" aria-live="polite">
            {describe(value, current, bill)}
          </p>
        )
      )}
    </div>
  );
}
