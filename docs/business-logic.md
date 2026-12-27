# bill chill — Business Logic

The domain rules that govern how bill state is computed, when payments apply to which cycles, and how the app decides what to surface as actionable. Code that touches the bill domain (state derivation, payment recording, dashboard/action-panel views) should reason from these rules.

Page-level UX specs live alongside this in `docs/pages/`. They reference these rules but don't redefine them.

---

## JIT in detail

`bill_instances` is a **historical ledger of resolved cycles**. It never contains future or pending rows. No background jobs, no nightly reset, no "current cycle" flag.

A bill's current state is *always* derived in memory from:

1. The bill blueprint (`dueDayOfMonth` and any previous due days, optional `payScheduleId`)
2. The schedule it's assigned to, if any (`payDate`, `isActive`)
3. The ledger of resolved cycles for this bill
4. `today`

When a new calendar month begins, the "reset" happens implicitly: there's no instance for the new month's cycle yet, so that cycle derives to `SCHEDULED` (then `DUE_NOW` / `OVERDUE` once the relevant date passes).

This is the central thesis of the app. Don't add stored state flags for cycles, pending payments, or "current period" — the ledger is the source of truth.

**What the ledger records is a *resolution*, not strictly a payment.** A row says *this cycle is finished, and here is how* — `kind = 'PAYMENT'` or `kind = 'SKIP'`. That distinction is what lets [Skipped Cycles](#skipped-cycles) exist without violating the rule above: a skip is an irreducible user decision, not derived state, so storing it is recording a fact rather than caching a computation.

---

## Nearest Unresolved Date Logic

When the user marks a bill as paid, the system computes which cycle the payment applies to:

1. Starting from the current month, walk forward month-by-month looking for an occurrence of `dueDayOfMonth` (clamped via the date-math rule below) that has no existing `bill_instance` — paid **or** skipped; either one resolves the cycle
2. The first match is the `dueDate` stamped on the new instance

**The look-ahead is unbounded.** If Jan, Feb, and March are already paid and the user pays again, the system stamps April. This is what enables the pay-ahead workflow.

**The walk does not look backward.** If the user adds a bill mid-month and misses paying it for the past two months, those past cycles are never "rediscovered" by the nearest-unresolved logic. Recording payments for past cycles is done explicitly via the **Log Historical Payment** flow on the bill detail page, which sets `dueDate` directly without invoking nearest-unresolved. See [Historical Payment Cycle Selection](#historical-payment-cycle-selection) for how that flow constrains `dueDate`.

**The walk also skips cycles that predate `bill.createdAt`.** A bill added on June 25 with `dueDayOfMonth = 11` won't surface June 11 as overdue — the bill didn't exist for that cycle, so it isn't owed for it. The walk advances to July 11 (the first cycle on or after creation), which makes the bill derive to `UPCOMING` / `PAID` depending on calendar position. Without this guard, mid-month additions with a past-day due-day flash as `OVERDUE` from the moment they're created.

**Implementation:** `computeNearestUnresolvedDueDate(bill, instances, today, createdAt?)` in [src/features/bills/bills-helpers.ts](src/features/bills/bills-helpers.ts). `createdAt` is optional only for legacy call sites; production callers (state derivation, payment recording, Pay dialog) always pass it.

**UI contract:** any UI that triggers a payment must display which `dueDate` the payment is being applied to *before* the user confirms. Skipping this contract risks the user paying for a cycle they didn't intend.

**Prefer naming the cycle over inferring it.** `recordBillPayment` accepts an explicit `dueDate` and validates it against `assertCanonicalCycle`; nearest-unresolved is only the fallback when the caller omits it. The dashboard and drawer render one row per cycle, so the row the user clicked *is* the cycle recorded. Inference is a liability here: the client derives from a bounded ledger window while the server reads the whole table, so the two can disagree about which cycle is next.

---

## Historical Payment Cycle Selection

The **Log Historical Payment** flow constrains `dueDate` so that every written instance corresponds to a canonical cycle the derivation walk can see. Free-form dates are not accepted: every `dueDate` written by this flow equals `cycleDueDateFor(bill, y, m)` for some `(y, m)`.

The drawer operates in one of two modes:

1. **Catch-up mode** — if any cycle between `createdAt` and today's month is unpaid, the UI offers those cycles in a dropdown (oldest first, oldest pre-selected). Computed by `computeEligibleHistoricalCycles(bill, instances, today, createdAt)`. Future cycles are never offered — those go through Mark Paid, which uses nearest-unresolved.

2. **Extend-history mode** — if every cycle from `createdAt` forward is already paid, the UI shows a single cycle one calendar month before the oldest instance's `dueDate`, clamped via the date-math rule. Confirming logs it; reopening offers the cycle before *that*. This is a record-keeping path for users who want a complete ledger predating when they added the bill, not a "fix a missed cycle" path. Computed by `computeExtendedHistoricalCycle(bill, instances)`.

Catch-up takes precedence: while any unpaid in-range cycle exists, extend mode is unavailable. This avoids sparse ledgers where a user skips a known gap to log even older history.

If the bill has no instances and no eligible in-range cycles (only possible for a bill created in the future, which the UI doesn't allow), the drawer disables submission.

**Why constrain it:** free-form `dueDate` entry let users save instances whose `dueDate` didn't match any cycle the derivation asks about. Those instances are invisible to derivation — the cycle stays `OVERDUE` forever despite the recorded payment, and they show up as orphaned rows in the ledger UI. `assertCanonicalCycle` enforces the same constraint server-side for any caller that names a cycle explicitly.

**Implementations:** `computeEligibleHistoricalCycles` and `computeExtendedHistoricalCycle` in [src/features/bills/bills-helpers.ts](src/features/bills/bills-helpers.ts). Tests in [src/features/bills/bills-helpers.test.ts](src/features/bills/bills-helpers.test.ts).

---

## Date Math Rule

Always compare `today.getDate()` against `Math.min(daysInCurrentMonth, targetDay)`, never against the raw `dueDayOfMonth` / `payDate`.

This means a bill due on the 31st is correctly treated as due on the 28th in February without special-casing. `clampDayToMonth(day, year, month)` in `bills-helpers.ts` does this.

The rule applies anywhere you compare a stored day-of-month against the calendar — state derivation, schedule selection, sorting by "upcoming this month," etc.

---

## The Outlook — Bill-Cycle Derivation

The unit of derived state is a **bill-cycle**, not a bill. A bill contributes one entry per billing cycle inside the horizon, so a bill settled for August and owed for September is represented as *both*, rather than collapsing into a single ambiguous "paid".

For each bill, independently — there is no global selection step:

```
cycleDueDate — a calendar occurrence of the bill's due day for that month (clamped per the
               date-math rule; see Changing the Regular Due Day)
dueDate      — cycleDueDate, unless this one cycle was moved (see Moved Due Dates)
payByDate    — the latest occurrence of the bill's schedule payDate at or before
               dueDate; equal to dueDate when the bill has no active schedule
               or the cycle was moved
status       — today compared against those two dates
```

**Horizon:** the current month's occurrence and the next month's. Cycles predating `bill.createdAt` are skipped, mirroring the guard in [Nearest Unresolved Date Logic](#nearest-unresolved-date-logic).

| Status | Condition |
|---|---|
| `SKIPPED` | A `SKIP` instance exists for this `cycleDueDate` |
| `PAID` | A `PAYMENT` instance exists for this `cycleDueDate` |
| `OVERDUE` | Unresolved and `today > dueDate` |
| `DUE_NOW` | Unresolved and `payByDate <= today <= dueDate` |
| `SCHEDULED` | Unresolved and `today < payByDate` |

**The resolution outranks the calendar.** A skipped cycle whose due date has passed must never derive to `OVERDUE` — see [Skipped Cycles](#skipped-cycles).

`DUE_NOW` is the state formerly called `MISSED_SCHEDULE`. Same condition, actionable framing: the pay date has arrived, the vendor deadline has not. When `payDate == dueDayOfMonth` the status goes straight `SCHEDULED → OVERDUE` with a single-day `DUE_NOW` window on the due date itself.

**Orphaned bills derive as unscheduled** — an archived schedule contributes no `payDate`, so `payByDate` falls back to `cycleDueDate`.

**Buckets.** Cycles group into `OVERDUE`, `DUE_NOW`, `THIS_MONTH`, `NEXT_MONTH`. The first two are defined by status; the last two by the calendar month of `dueDate`. Consequently `THIS_MONTH` and `NEXT_MONTH` only ever hold `SCHEDULED` and `PAID` cycles — **nothing in them is actionable today**, which is what lets the UI collapse them by default without hiding anything actionable.

**Nothing is filtered.** `buildBillOutlook` emits every in-horizon cycle of every active bill. Surfaces group and order; they never drop. This is the property the model exists to guarantee.

### Why there is no "active schedule"

An earlier model picked one winning schedule (the earliest unfinished pay session) and scoped the dashboard to it. It was removed because the selection was load-bearing in ways that silently lost data:

- A bill overdue on a *non-winning* schedule appeared on no surface at all.
- Session completeness asked whether an instance existed at a session-relative target cycle. Once that cycle was in the past, `computeNearestUnresolvedDueDate` — which never walks backward — could not produce it, so **Mark Paid could never complete the session** and the schedule held the slot indefinitely, masking every other schedule.
- Session-relative and calendar-relative notions of "paid" disagreed, so a fully-owed pay-ahead session could render as "All caught up".

Per-bill `payByDate` has no selection step, so none of these failure modes have anywhere to live. Schedules are a grouping and labelling device in the UI (tab strip), never a gate.

---

## Skipped Cycles

A cycle can be finished without money moving — the vendor billed nothing, the balance was zero, a credit covered it, or an old cycle was abandoned and never will be paid. That outcome is recorded as a `bill_instances` row with `kind = 'SKIP'`.

### Why it lives in the ledger

`UNIQUE(billId, dueDate)` already says *one row per cycle*. Putting skips in the same table makes that constraint say *one resolution per cycle* as well — a cycle cannot be both paid and skipped, and the database enforces it with no application-level cross-check. A separate `bill_skips` table would have created a second source of truth about whether a cycle is finished, needing a manual guard to keep the two consistent and a UNION to get skips into the History ledger.

### `amountActual` is `0`, never `NULL`

Zero is arithmetically correct everywhere: a skipped cycle contributes nothing to settled totals, bucket totals, month totals, or the History selection sum. Every summing site stays correct without filtering on `kind`. The places that must branch are *display* sites, which have to branch anyway to render the label.

### Derivation rules

- **The resolution outranks the calendar.** `SKIPPED` is returned before any date comparison, so a skipped cycle past its due date never comes back as `OVERDUE`. Without this the feature does nothing.
- **`SKIPPED` buckets like `PAID`** — by calendar month, never into `OVERDUE`/`DUE_NOW`. This preserves the invariant that `THIS_MONTH` and `NEXT_MONTH` hold nothing actionable, which is what lets the UI collapse them by default.
- **`isPaid` means money moved; `isResolved` means the cycle is finished.** Conflating them either resurfaces skips as owed or inflates settled dollars. `BillOutlook.skipped` is tracked apart from `.settled` for the same reason — "4 settled · $312" when one of the four moved no money is a countable claim that doesn't add up.
- **The nearest-unresolved walk steps over skips**, because a skip occupies `(billId, dueDate)` exactly as a payment does. Same for `computeEligibleHistoricalCycles`: a skipped cycle is not re-offered for backfill.

### Reversal

Unskipping is a plain `DELETE` of the row, after which the cycle derives to whatever it would have been. No undo state is stored anywhere — this falls out of the ledger model rather than being designed in.

`unskipCycle` carries `kind = 'SKIP'` in its predicate and `deleteBillInstance` carries `kind = 'PAYMENT'` in its. The two endpoints cannot perform each other's job, so a stale client pressing "Unskip" can never destroy a payment record.

### Where a skip can be created

Only from surfaces that name the cycle explicitly:

1. **The cycle-resolution dialog** (dashboard and actions drawer) — in-horizon cycles.
2. **The Log Historical Payment drawer** — out-of-horizon cycles. This is the *only* surface that reaches cycles older than the current month, so without it an abandoned old cycle could never be cleared.

Bill detail's own `Mark Paid` (`PayBillDialog`) deliberately has no skip action: it infers its cycle client-side, and inferring which obligation to *silence* is a worse bet than inferring which to pay.

---

## Moved Due Dates

A single cycle's due date can be moved, for example when a vendor grants an extension. The change is one row in `due_date_changes`, keyed by `UNIQUE(billId, cycleDueDate)`, with the new date and an optional reason.

**Why it is stored, and why not in the ledger.** Like a skip, a moved date is a user decision that nothing else can derive. Unlike a skip, it does not finish the cycle, so it cannot live in `bill_instances`, which only holds resolved cycles.

- **`cycleDueDate` stays the cycle's identity.** Payments and skips are recorded against the original date, so every canonical-cycle rule above still holds. `BillCycle.dueDate` is when it is actually due; status, bucket, ordering, and `daysLate` use that.
- **Later cycles don't move.** A bill due on the 1st and moved to January 26 is next due February 1.
- **The new date must fall after the original and before the next regular due date** (`newDueDateBounds`), so cycles never swap order.
- **The moved date replaces the schedule's pay date** for that cycle: `payByDate = dueDate`. The user picked the date directly, and deriving a pay date from it could ask for payment before the extension starts.
- **A cycle moved into the next month stays in the horizon** through the month it is now due in. The nearest-unresolved walk starts a month early in the same case.
- **A cycle moved past the end of next month is still shown**, under `NEXT_MONTH`. Dropping it would hide an owed bill.
- Changing the bill's regular due day deletes moves on cycles that take the new day, since those dates no longer exist. Moves on earlier cycles stay.

Changes are embedded in each bill (`BillWithSchedule.dueDateChanges`) rather than fetched separately, so no surface can derive a cycle without them.

---

## Changing the Regular Due Day

`bills.dueDayOfMonth` holds the newest due day. When it changes, the day that applied before is kept in `previous_due_days` with the last month it covers (`lastMonth`, inclusive). A month uses the row with the earliest `lastMonth` at or after it, or `dueDayOfMonth` when there is none. `cycleDueDateFor` is the only place that rule lives.

**Why it is stored.** Ledger rows are matched to cycles by exact date. Applying a new day to every month moves settled cycles away from their ledger rows, so they come back as overdue. The old day can't be recovered from anything else, because a bill may have no ledger rows for those months.

- **The day is edited by picking the next due date**, not by typing a number. The date gives both the new day and the month it starts in (`dueDayChange` on `updateBill`). The day can't be written without a start date.
- **It can only start after the latest paid or skipped month** (`firstDueDateBounds`, enforced on the server by `planDueDayChange`).
- **Unresolved cycles before the start month keep their date**, whether overdue or still ahead.
- **A new change replaces any change starting in the same month or later.**
- **A short month can't show the 29th to 31st.** When the picked date is the last day of its month, the form offers "Last day of every month", which stores 31.
- There is still exactly one cycle per calendar month.

---

## Auto-Pay Treatment

`isAutoPay` is **informational only.** Auto-pay bills:

- Use the same state derivation as manual bills
- Need a `bill_instance` recorded to be considered paid — the ledger is still the source of truth
- Render with a small visual indicator (the teal check icon) so the user knows it's hands-off, but actionability and state are otherwise identical

The user is expected to mark auto-pay bills paid after the charge clears. The alternative — treating `isAutoPay && today >= dueDay` as implicitly paid — was considered and rejected: it diverges from the ledger-as-source-of-truth principle and silently masks failed auto-charges.

---

## Orphaned Bills

A bill with `payScheduleId` pointing at an archived (`isActive = false`) schedule is **orphaned**. Surfaced via the `isOrphaned` flag on `BillWithSchedule`. Derivation treats an orphaned bill the same as an unassigned one: `effectivePayDate` returns `null`, so `payByDate` collapses to `cycleDueDate` and the bill can never sit in `DUE_NOW` ahead of its own deadline.

UI surfacing:
- Bills page: amber `(inactive)` text after the schedule name
- Schedules page Unassigned pool: orphans grouped here
- Bill Actions drawer: orphans appear under attention or upcoming based on their derived state, no special tag

Restoring or reassigning the schedule resolves the orphan automatically — no migration required.

---

## Double-Payment Prevention

`UNIQUE(billId, dueDate)` on `bill_instances` is the last line of defense against accidental double-recording (race conditions across tabs/devices, retried server calls, etc.). It doubles as the guarantee that a cycle has exactly one resolution — see [Skipped Cycles](#skipped-cycles).

Server functions that record payments catch the constraint violation and throw `ConflictError`. The message is worded by looking up what actually occupies the cycle, since "a payment already exists" would be false when the blocker is a skip. The UI surfaces this inline on the Pay confirmation dialog and the Log Historical Payment drawer — the user sees that the cycle is already recorded and can cancel.

Frontends should also disable Pay buttons optimistically after the first click in the same session.

---

## Multi-Device / Stale Data

TanStack Query handles SWR. Any mutation invalidates the relevant query keys so other tabs/devices catch up on next focus or interval. Specific invalidation patterns are defined per-hook in `*-queries.ts`.

Schedule-level mutations (archive/restore/delete) must invalidate `billKeys.lists()` and `billKeys.details()` because the schedule's `isActive` flag is part of every bill's joined data — leaving bill caches stale produces phantom orphan states.

---

## Ledger Fetch Window

`listRecentInstances` returns instances whose `dueDate` falls in the **two previous, current, or next** months. The previous month is needed for [moved due dates](#moved-due-dates), and the one before it covers the server's clock reaching a new month before the user's. Next month is not optional: pay-ahead writes instances with future `dueDate`s, and every client-side derivation treats a missing instance as unpaid. A narrower window makes the client believe a settled cycle is still owed while the server, reading the full ledger, disagrees.

Any change to the outlook horizon must widen this window to match.

---

## Reference Implementations

- **Skip / unskip server functions:** `skipBillCycle` and `unskipCycle` in [src/features/bills/bills-service.ts](src/features/bills/bills-service.ts)
- **Outlook derivation (cycles, pay-by, status, buckets):** [src/features/bills/bills-outlook.ts](src/features/bills/bills-outlook.ts) · tests in [bills-outlook.test.ts](src/features/bills/bills-outlook.test.ts)
- **Nearest-unpaid, date-math, historical cycles, cycle validation:** [src/features/bills/bills-helpers.ts](src/features/bills/bills-helpers.ts) · tests in [bills-helpers.test.ts](src/features/bills/bills-helpers.test.ts)
- **Shared outlook context:** [src/components/bill-outlook-provider.tsx](src/components/bill-outlook-provider.tsx) — the dashboard, banner, and drawer all read one derivation
