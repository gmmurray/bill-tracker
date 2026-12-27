# Dashboard Page

**Route:** `/dashboard`
**Auth:** Required (`/_authenticated`)

---

## Workflow framing

The dashboard answers two questions and refuses to answer any others by hiding things:

1. **What can I pay right now?**
2. **How far through the month am I?**

Its governing constraint is that **nothing is ever filtered out**. Every active bill appears, once per billing cycle in the horizon. Sections group and order; they never drop. A user must be able to confirm that the list is the whole set — that guarantee is the reason the page exists in this form.

All state is derived in memory by `buildBillOutlook` (see [../business-logic.md](../business-logic.md#the-outlook--bill-cycle-derivation)). No new server functions, no persisted dashboard state.

---

## Layout

### Header

`h1` reads `"Today, {weekday, month day}"`, with the subtitle `"Everything due through the end of next month."` — the subtitle states the horizon so the list's boundaries are explicit rather than inferred.

### Stat cards (two, half-width)

- **Owed now** — `OVERDUE + DUE_NOW` totals, in dollars and bill count. Reads `"Nothing due"` when clear; this is the page's only persistent all-clear signal, since the banner hides itself when there's nothing to report. Takes `chill-peach` styling when anything is overdue.
- **Settled this month** — dollars settled, `n/m` cycle count, and a `chill-teal` progress bar over the month's total. Scoped to cycles whose `dueDate` falls in the current calendar month, derived from the same cycle list the sections render.
  - The `n/m` count and the bar are **resolved** cycles (paid + skipped) — the card answers *how far through the month am I*, and a skipped cycle is done. The dollar figure is **payments only**. When any month cycle is skipped, the count line appends ` · {k} skipped`.
  - The `of $X` denominator shrinks by a skipped bill's expected amount, because a skip contributes `amountCents = 0`. That is correct rather than a bug: it is money you are no longer going to pay this month.

There were formerly three cards. An aggregate across the whole horizon was removed: its window ran from roughly four to nearly nine weeks depending on the date, so it roughly doubled at each month rollover with no change in the underlying bills, and it merely re-summed totals already printed in the section headers.

### Schedule tabs

`All` (default) plus one tab per active schedule, plus `Unassigned` when any unassigned or orphaned bill exists. Each tab carries a count of owed cycles.

Tabs filter the rendered list, but `All` is the default and every tab shows its count, so no tab is load-bearing. Selection lives in the `tab` search param, which is **optional** — `/dashboard` with no params means `All`, keeping the PWA start URL clean.

### Sections

Four, in urgency order: `Overdue`, `Pay now`, `This month`, `Next month`.

Each header shows the label, a count badge of owed cycles, and a total — owed dollars, or `"{n} settled · {amount}"` when nothing is left, with ` · {k} skipped` appended when the section holds skips. A collapsed section's header is all that remains of its rows, so it has to account for every one of them.

**Sections open by default only when they hold something actionable today.** Since `THIS_MONTH` and `NEXT_MONTH` structurally cannot contain `OVERDUE` or `DUE_NOW` cycles, they always start collapsed; `Overdue` and `Pay now` always start expanded. Collapsing hides rows, never their existence — the count and total stay on the header.

A section re-applies its default when it crosses the actionable boundary, so settling the last actionable row folds it away and a newly-owed cycle springs it open.

### Row

Bill name (links to detail, struck through when settled), an auto-pay icon when applicable, a timing line, the amount, and one action-slot control. A left border accent marks `OVERDUE` (coral) and `DUE_NOW` (amber).

The timing line always names the actual cycle date:

| Status | Text |
|---|---|
| `PAID` | `Settled for {due}` |
| `SKIPPED` | `Skipped for {due}` |
| `OVERDUE` | `Due {due} · {n} days late` |
| `DUE_NOW` / `SCHEDULED` | `Pay date {payBy} · due {due}`, or `Due {due}` when unscheduled |

When a cycle's [due date was moved](../business-logic.md#moved-due-dates), `{due}` is the new date and ` · moved from {original}` follows it, with the reason on its own line. Settled and skipped rows name the original cycle, followed by ` · moved to {new}`.

The action slot holds `Mark Paid` when unresolved, a `Paid` badge when settled, and `Unskip` when skipped.

**A skipped row carries no `Skipped` badge here.** The timing line and the em-dash in the amount column already state it twice; the slot is better spent on the one thing the row cannot otherwise offer — the way back. (The History table and the bill detail ledger *do* show the badge: neither has a timing line to carry the state.)

**Skipped rows are muted but not struck through.** Strikethrough is the settled treatment and reads as "money moved". The amount renders `—`, not `$0.00` (which implies a zero-dollar payment) and not the expected amount (which implies it is still owed).

Rows deliberately carry **no schedule name**. The pay date conveys which session a bill belongs to, and the tab strip carries schedule identity; re-labelling every row reintroduces the "which session am I in" question this design removes.

### Footer

`"{n} cycles across {m} bills, through {date}."` — a countable claim the user can check against the rows, not a reassurance.

---

## Cycle Resolution Dialog

`AlertDialog`, titled with the bill name alone. Shows the cycle being resolved, the pay date when it differs, and an editable amount prefilled from `amountExpected`. Footer: `Skip cycle` (pinned left with `mr-auto`) · `Cancel` · `Record payment`.

The dialog resolves **the cycle from the row that opened it**, passing `dueDate` explicitly to `recordBillPayment` or `skipBillCycle`. Nothing is inferred at confirm time. Its predecessor recomputed nearest-unresolved from a bounded client-side ledger and could therefore name a cycle the server would not actually write.

**Why skip lives here rather than on the row.** `business-logic.md` requires that a cycle be named before it is acted on. A row-level skip control cannot honour that — it would act immediately from a row that names the cycle only in short form. This dialog already renders the full cycle date in its own bordered block directly above the buttons, so routing skip through it satisfies the contract for free. It also keeps `Mark Paid` the single primary action in a 96px slot on a phone.

**The title is the bill name alone** — not `Mark {bill} as paid`. That sentence would be asserted at the exact moment the user is choosing between two resolutions, so it cannot name one of them. The row button keeps `Mark Paid`: it names the overwhelmingly common action, and `Record payment` is no more inclusive while being wide enough to force the row's `w-24` slot to `w-32`.

**`Skip cycle` acts immediately, with no nested confirm.** The user is already inside a dialog naming the cycle, no money moves, and the resulting row offers `Unskip` in the same place.

**`Move due date`** sits under the cycle date and swaps the dialog to a small form: new date, optional reason, and `Restore original` when the cycle was already moved. It lives here for the same reason skip does.

Conflicts (`UNIQUE(billId, dueDate)`) surface inline; the dialog stays open. The message is worded by kind, so trying to pay a cycle another device skipped reads *"This cycle is marked skipped."*

Resolving a cycle outside the horizon still goes through **Log Historical Payment** on the bill detail page, which has its own `Skip cycle` action.

---

## Data Dependencies

All read through `BillOutlookProvider`, which owns the single derivation shared with the banner and drawer.

| Hook | Purpose |
|---|---|
| `useBills({ scheduleId: 'all', manualOnly: false })` | All active bill blueprints |
| `usePaySchedules()` | Active schedules — the tab strip |
| `useRecentInstances()` | Ledger for previous, current, and next month |
| `useRecordBillPayment()` | Cycle resolution dialog |
| `useSkipBillCycle()` | Cycle resolution dialog |
| `useUnskipCycle()` | Row-level `Unskip` |
| `useChangeDueDate()` / `useResetDueDate()` | Move or restore a cycle's due date |

The route loader pre-warms all three queries.

---

## Today / Midnight Refresh

`BillOutlookProvider` holds `today` in state and schedules a `setTimeout` for the next local midnight, re-scheduling after each bump. Because every surface reads `today` from that one provider, the dashboard, banner, and drawer can't drift apart overnight.

---

## Future Considerations

Captured centrally in [../future.md](../future.md) under the **Dashboard** section.
