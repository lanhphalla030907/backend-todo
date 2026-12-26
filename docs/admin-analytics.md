# Admin Analytics & User Management

## Overview

The `/admin` API provides platform-wide analytics and a paginated user directory built exclusively from live PostgreSQL data via Prisma aggregates. There is no mock or seeded analytics data.

## Schema changes

Migration `20261226063620_add_admin_role_and_last_active_at`:

- `Role` enum: `USER` (default), `ADMIN`
- `users.role` (`Role NOT NULL DEFAULT 'USER'`)
- `users.lastActiveAt` (`TIMESTAMP(3) NULL`) with index `users_lastActiveAt_idx`

Existing users keep `USER` by default. To grant admin access to an existing account:

```bash
cd backend
npm run admin:promote -- user@example.com
# Revoke:
npm run admin:demote -- user@example.com
```

New access tokens include `role`, and `/auth/me`, `/auth/login`, and `/auth/register` return `user.role` (additive fields; existing authentication behavior is unchanged). Refresh tokens read the current role from the database so role changes propagate on the next refresh.

## Authorization

Every `/admin/*` route is protected by `@UseGuards(JwtAuthGuard, AdminGuard)`:

1. `JwtAuthGuard` (`passport-jwt`) verifies the Bearer access token and populates `request.user`.
2. `AdminGuard` loads the user's current `role` from the database on **every** admin request and throws `403 Forbidden` unless it is `ADMIN`. It throws `401 Unauthorized` when unauthenticated.

Checking the database rather than trusting the JWT claim means granting or revoking `ADMIN` takes effect immediately, without waiting for the 15-minute access token to expire or for refresh-token rotation. The frontend `/admin` and `/admin/users` routes additionally check `user.role === 'ADMIN'`, but the backend guard is authoritative.

All query DTOs use `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, and the user list explicitly selects non-sensitive fields (never `passwordHash` or tokens).

## Activity tracking & DAU/WAU/MAU definition

- **Meaningful activity**: a successful request on a `@TrackActivity()` protected controller — `GET /dashboard`, `GET /dashboard/analytics`, `/tasks/*`, `/notes/*`, `/calendar/*`, `/notification-settings/*`. Authentication endpoints (`/auth/*`), Telegram webhooks, and `/admin/*` analytics polling are excluded so polling cannot inflate metrics.
- **`lastActiveAt`**: updated with a best-effort global interceptor after a tracked request succeeds. A process-local 5-minute per-user throttle avoids repeated writes, plus an atomic conditional `updateMany` (`lastActiveAt IS NULL OR lastActiveAt < now - 5 min`) guards against concurrency and server restarts. Failures are logged and never break the user's request.
- **Timezone**: all local day/week/month boundaries use `Asia/Phnom_Penh` (UTC+07:00, no DST). Daily ranges are half-open UTC intervals `[startUtc, endUtc)` derived from local `YYYY-MM-DD` dates.
- **DAU** (daily active users): distinct users whose `lastActiveAt` falls within **today** in `Asia/Phnom_Penh`.
- **WAU** (weekly active users): distinct users whose `lastActiveAt` falls within the **last 7 local days including today** (`today - 6` through `today`).
- **MAU** (monthly active users): distinct users whose `lastActiveAt` falls within the **last 30 local days including today** (`today - 29` through `today`).
- Users with `lastActiveAt = NULL` (no tracked activity since the column was introduced) are not included in DAU/WAU/MAU.
- `GET /admin/dashboard/user-activity` also returns zero-filled time series:
  - `daily`: distinct active users per local day (daily active counts)
  - `weekly`: distinct active users per Monday-aligned local week
  - `monthly`: distinct active users per calendar month

All buckets are computed in PostgreSQL with `AT TIME ZONE 'Asia/Phnom_Penh'` and `COUNT(DISTINCT "id")`, never by loading rows into Node memory.

## Endpoints

All responses are wrapped in `{ "data": ... }`.

| Endpoint | Query params | Description |
| --- | --- | --- |
| `GET /admin/dashboard/overview` | — | KPIs: `totalUsers`, `activeUsersToday` (DAU), `newUsersToday`, `activeUsersLast7Days` (WAU), `activeUsersLast30Days` (MAU), `totalTasks`, plus `timezone` and `generatedAt`. |
| `GET /admin/dashboard/user-growth` | `range=7d\|30d\|90d` (default `30d`) | Zero-filled daily new-user registrations: `{ range, timezone, startDate, endDate, totalNewUsers, series: [{ date, newUsers }] }`. |
| `GET /admin/dashboard/user-activity` | `range=7d\|30d\|90d` | `summary` (DAU/WAU/MAU) plus `daily`, `weekly`, and `monthly` zero-filled active-user series. |
| `GET /admin/dashboard/engagement` | `range=7d\|30d\|90d` | Daily `tasksCreated`, `tasksCompleted`, `notesCreated`, and `totals`. Task completion is counted on `updatedAt` where `isDone = true`, consistent with user-facing analytics. |
| `GET /admin/users` | `page` (≥1, default 1), `limit` (1–100, default 10), `search` (≤100, name/email case-insensitive), `sortBy=createdAt\|lastActiveAt`, `sortOrder=asc\|desc`, `activity=all\|7d\|30d` | Paginated `{ users, pagination, filters, timezone }`; each user has `id, name, email, role, createdAt, lastActiveAt, totalTasks, status` (`ACTIVE` if active within the last 30 local days, otherwise `INACTIVE`). |

### Performance

- KPI counts use indexed `COUNT(*)` / `COUNT` with `lastActiveAt` and `createdAt` range predicates.
- Chart series use SQL `GROUP BY` on timezone-converted date/week/month buckets; there is no full-table scan into application memory.
- `GET /admin/users` pages via `skip`/`take` with an explicit `select`, and aggregates task counts with a single `task.groupBy({ where: { userId: { in: pageUserIds } } })`.

## Limitations

- Activity history begins when this migration is deployed; `lastActiveAt` is a single latest timestamp, not a full event log, so DAU/WAU/MAU cannot be reconstructed retroactively.
- Throttle state is per Node process; multiple backend replicas may permit up to one extra write per user per 5-minute window (the conditional DB update still prevents stale overwrites).
- Admin endpoints are read-only; user role management is performed with the CLI script or directly in the database.
