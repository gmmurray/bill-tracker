# bill chill — CLAUDE.md

## Project Overview

**bill chill** is a personal bill-tracking app. The database is a lean historical ledger of resolved cycles — all bill state is derived on the fly from that ledger plus the bill blueprints. Detailed domain rules live in [docs/business-logic.md](docs/business-logic.md); consult it for cycle derivation, payment cycle logic, or pay-by dates.

**Stack:** TanStack React Start (SSR), TanStack Router (file-based), TanStack Query, Clerk auth, Drizzle ORM, Cloudflare D1 (SQLite), Cloudflare Workers, Tailwind CSS v4, Radix UI, Biome, TypeScript strict.

---

## Core Paradigm: Just-In-Time (JIT)

`bill_instances` is **a historical ledger of resolved cycles**. No future or pending rows. No background jobs, no nightly resets. Bill state is computed in memory from the ledger + blueprints + `today`.

When a new month begins the "reset" is implicit — there's no instance for the new cycle yet, so the bill derives to `UPCOMING`. Never add stored state flags for cycles, pending payments, or "current period."

Details and algorithms: [docs/business-logic.md](docs/business-logic.md).

---

## Data Model

Five tables (see `src/db/schema.ts`):

**`pay_schedules`** — A named workflow session.
- `payDate`: day of the month the user settles this group of bills — *not* a paycheck date
- Users may have multiple active schedules
- `isActive`: soft-delete flag for archiving

**Copy conventions for `payDate`:** the field's canonical UI label is **"Pay date"**. In running copy, **"Pay on {ordinal}"** (verb form, e.g. "Pay on the 15th") and **"settle / settlement"** ("...the day you settle this group of bills") are valid substitutes — use them when the noun form reads awkwardly or when the surrounding sentence wants verb energy. Don't introduce other synonyms.

**`bills`** — A recurring bill blueprint.
- `dueDayOfMonth`: actual vendor deadline. Holds the newest day; earlier months may have used another, so derive dates with `cycleDueDateFor(bill, year, month)`, never from this field alone
- `amountExpected`: expected amount in **cents** (integer)
- `payScheduleId`: optional schedule assignment — a budgeting grouping, not a constraint. Bills can be paid ahead of `dueDayOfMonth`.
- `isAutoPay`: informational only; auto-pay bills still need an instance recorded to count as paid

**`bill_instances`** — A resolved cycle. Created when the user marks a bill paid *or* skips the cycle.
- `dueDate`: the **normalized calendar date** for the cycle being resolved (e.g. `2026-02-15`), not when the user clicked Pay
- `kind`: `'PAYMENT'` or `'SKIP'`. A row records *how* a cycle was finished — a skip is an irreducible user decision, not derived state, which is why it belongs here and not behind a flag elsewhere
- `amountActual`: amount actually paid, in **cents**. Always `0` for a `SKIP`, which keeps every sum in the app correct without filtering on `kind`
- `paidAt`: timestamp of the record
- `UNIQUE(billId, dueDate)` prevents double-recording *and* guarantees one resolution per cycle — server functions catch this and throw `ConflictError`

**`due_date_changes`** — A one-time due date move for a single unresolved cycle. `cycleDueDate` is the original date and stays the cycle's identity; `newDueDate` is when it's actually due. See [Moved Due Dates](docs/business-logic.md#moved-due-dates).

**`previous_due_days`** — The due day a bill had through a given month, kept when its regular due day changes. See [Changing the Regular Due Day](docs/business-logic.md#changing-the-regular-due-day).

**`cycleDueDate` vs `dueDate`:** on a derived `BillCycle`, record against `cycleDueDate`; compare and display with `dueDate`.

**`isPaid` vs `isResolved`:** on a derived `BillCycle`, `isPaid` means money moved and `isResolved` means the cycle is finished by either route. Use `isPaid` for dollar figures and `isResolved` for "is there anything left to do". Conflating them either resurfaces skips as owed or inflates settled totals.

**Amounts are always integers in cents.** Divide by 100 for display. Never store floats.

### Date Math Rule

Always compare `today.getDate()` against `Math.min(daysInCurrentMonth, targetDay)` — never against raw `dueDayOfMonth` / `payDate`. Use `clampDayToMonth(day, year, month)` from `bills-helpers.ts`. This makes "due on the 31st" safely evaluate in February without special-casing.

---

## Navigation

Primary surfaces:

- **Dashboard** (`/dashboard`) — daily action view ([docs/pages/dashboard.md](docs/pages/dashboard.md))
- **Bills** (`/bills`) — bill management CRUD
- **Schedules** (`/schedules`) — pay schedule management ([docs/pages/schedules.md](docs/pages/schedules.md))
- **History** (`/history`) — chronological payment ledger ([docs/pages/history.md](docs/pages/history.md))
- **Bill Actions drawer** — global, app-wide ([docs/pages/actions.md](docs/pages/actions.md))

Each surface owns one axis: dashboard is by cycle, bills is by blueprint, history is by time.

Bill detail is reached from all of them, so it takes an optional `from` (and `fromPage`) search param and points its back link at wherever the user actually came from — see [docs/pages/history.md](docs/pages/history.md#returning-from-bill-detail). New links into `/bills/$billId` should pass it; omitting it falls back to Bills.

---

## Project Conventions

- **Path aliases:** `#/*` and `@/*` both resolve to `src/*`
- **Formatting/linting:** Biome — run `pnpm check` before committing
- **Type checking:** `pnpm typecheck`
- **Auth:** All authenticated routes live under `/_authenticated`. Server functions touching user data must call `requireAuth()` / `getAuthUserId()` and use the returned `userId` — never trust client-supplied user IDs
- **DB access:** Use `getDb()` from `src/db/client.ts` inside server functions only
- **Migrations:** After schema changes run `pnpm db:generate`, then `pnpm migrate:local` to apply locally
- **Queries pre-warmed by router loaders.** Read queries on data-driven routes are pre-warmed via `queryClient.ensureQueryData` in the route loader, using `*QueryOptions(...)` factories from the feature's `*-queries.ts`. Components keep their `useQuery` calls; loader-backed routes don't render `isLoading` branches because the data is already in cache on first render.

### Component Structure

- **`src/components/ui/`** — Radix UI primitives wrapped and styled with Tailwind. Reusable base components only (Button, Dialog, Checkbox, etc.)
- **`src/components/`** — App-level shared components (layouts, nav, global drawers)
- **`src/features/`** — Feature modules. Pattern per feature:
  - `[feature]-service.ts` — server functions
  - `[feature]-queries.ts` — TanStack Query hooks + `*QueryOptions` factories
  - `[feature]-model.ts` — types + Zod schemas
  - `[feature]-helpers.ts` — pure utility functions (state derivation, date math, etc.)
  - `[feature]-constants.ts` — constants (only when needed)

Feature modules: `auth/`, `bills/`, `pay-schedules/`. Bill instance mutations (`recordBillPayment`, `logHistoricalPayment`, etc.) live under `bills/` — bill instances are not a standalone feature.

`bills/bills-outlook.ts` is the exception to the naming pattern: it's the pure derivation the dashboard, banner, and drawer all share, kept separate from `bills-helpers.ts` because it defines a model (bill-cycles, pay-by dates, buckets) rather than utilities.

### One derivation, no surface-local filters

The dashboard, attention banner, and actions drawer read a single `buildBillOutlook` result via `BillOutlookProvider`. Surfaces group, order, and collapse — they do not filter.

This is a hard rule, not a preference. These surfaces previously each ran their own predicate over the bill list, the predicates disagreed, and bills became invisible on every surface at once. If a new surface seems to need its own filter, add it to the outlook derivation with a test instead.

---

## Reference Docs

- **[docs/business-logic.md](docs/business-logic.md)** — domain rules (JIT, bill-cycle derivation, nearest-unresolved, skipped cycles, ledger fetch window, auto-pay, orphans, double-payment, multi-device)
- **[docs/pages/dashboard.md](docs/pages/dashboard.md)** — dashboard spec
- **[docs/pages/actions.md](docs/pages/actions.md)** — global Bill Actions drawer spec
- **[docs/pages/schedules.md](docs/pages/schedules.md)** — schedules pages spec
- **[docs/STYLE_GUIDE.md](docs/STYLE_GUIDE.md)** — color palette, component patterns, Tailwind conventions
- **[docs/TODO.md](docs/TODO.md)** — outstanding tasks
- **[docs/future.md](docs/future.md)** — deferred ideas, not committed work
