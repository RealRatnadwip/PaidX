# PaidX Account Recovery & Admin Support Plan

## 1. Goal & Security Reality
[dashboard/app/auth/page.tsx](dashboard/app/auth/page.tsx) supports **Forgot Password**, **Forgot Email**, and **Contact Admin** recovery paths alongside Sign In and Register.

Because PaidX uses **Supabase Auth** (`auth.users.encrypted_password`, bcrypt-hashed), admins cannot read a user's existing password in plaintext. Instead, recovery works through two secure paths:
1. **Self-Service Recovery (Instant):** User resets their password via email (`resetPasswordForEmail`) if they still have email access.
2. **Admin-Assisted Recovery (Escalation):** If the user lost access to their email, forgot which email/phone they registered with, or hit Supabase's email rate limit, they submit a **Recovery Request** from the login screen and connect with an **Admin** (`profiles.role === 'admin'`) in `/admin` to verify ownership and restore access (via a one-time recovery link, email update, or masked account hint).

---

## 2. System Architecture

```mermaid
flowchart TD
    User["User on /auth (Sign In)"] --> Choice{"Recovery Option"}
    Choice -->|"1. Has Email"| SelfReset["Self-Service Reset<br/>supabase.auth.resetPasswordForEmail()"]
    SelfReset --> ResetPage["/auth/reset-password<br/>Update password & sign in"]

    Choice -->|"2. Lost Email / Forgot Account / Rate-Limited"| HelpForm["Ask Admin Form<br/>POST /api/auth/recovery-request"]
    HelpForm --> DB[("Supabase Postgres<br/>account_recovery_requests")]
    HelpForm --> RefCode["Returns Ticket Ref: PX-REC-XXXX<br/>+ Status Tracker"]

    Admin["Admin in /admin"] --> Queue["Recovery & Support Queue<br/>GET /api/admin/recovery-requests"]
    Queue --> DB
    Admin --> Verify["Verify Ownership<br/>(Wallet address / Phone / Display Name)"]
    Verify --> Resolve["POST /api/admin/recovery-requests/:id/resolve"]
    Resolve --> SupaAdmin["Supabase Admin API<br/>(generateLink / updateUserById)"]
    Resolve --> Audit[("account_recovery_audit_log")]
    Resolve --> DB
```

### Roles & Access Control
- **`user` / `merchant` / `payer` / `normal_user`**: Can submit a recovery request from `/auth` (unauthenticated) and check status using their `reference_code` (`PX-REC-XXXX`) + `status_token`.
- **`admin`** (`public.profiles.role === 'admin'`): Exclusive operator role authorized to view recovery tickets, verify user identity, and issue recovery links / masked hints / email updates in `/admin` (as well as manage the Merchant Registry when connected as the on-chain owner).

---

## 3. User & Admin Flows

### Flow A — Self-Service Password Reset
1. User clicks **"Forgot password or email? Contact Admin"** on `/auth` (Sign In mode).
2. Enters their email → app calls `supabase.auth.resetPasswordForEmail(email, { redirectTo: getAuthRedirectUrl('/auth/reset-password') })`.
3. User clicks the link in their email → lands on `/auth/reset-password` → enters new password → redirected to `/auth`.

### Flow B — Connecting with Admin (Lost Email, Forgot Email, or Locked Out)
1. On `/auth`, user clicks **"Forgot password or email? Contact Admin"**.
2. User chooses issue type:
   - `forgot_password` (email not arriving / rate-limited)
   - `lost_email` (lost access to registered email; wants to bind a new email)
   - `forgot_email` (forgot which email/phone was used; provides wallet address / Hedera ID / phone)
3. User fills in:
   - **Account identifier hint** (known email, phone, display name, or connected wallet / Hedera account ID)
   - **Where to reach them** (alternate email, phone/Telegram/WhatsApp handle, or check-back-in-app)
   - **Short note** describing the issue
4. Backend creates a row in `account_recovery_requests` and returns a **Reference Code** (`PX-REC-XXXX`) + a secret **Check Token** (stored in `localStorage` or shown to copy) so the user can check ticket status right from `/auth` without logging in.

### Flow C — Admin Resolution Flow
1. Admin (`profiles.role === 'admin'`) opens `/admin` → **"Recovery & Support"** tab.
2. Sees pending requests with:
   - Issue type, submitted hints, contact channel, and **auto-matched `profiles` candidate** (e.g., matched by email, phone, or linked wallet address — never exposed to the public endpoint).
3. Admin verifies the user's identity (e.g., via wallet ownership / off-band contact) and picks an action:
   - **Generate Recovery Link:** Calls `supabase.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo: getAuthRedirectUrl('/auth/reset-password') } })` → provides one-time reset link to share securely with the user (or deliver via ticket status if verified).
   - **Update Registered Email:** Calls `supabase.auth.admin.updateUserById(userId, { email: newEmail, email_confirm: true })` when the user lost their old email.
   - **Send Masked Account Hint:** Marks ticket resolved with a masked hint (e.g., `s***@gmail.com`) when the user forgot which email they used.
   - **Reject Request:** Marks rejected with reason if verification fails.
4. Every action is recorded in `account_recovery_audit_log` with `actor_role: 'admin'`.

```mermaid
sequenceDiagram
    participant U as User (/auth)
    participant API as Next.js API
    participant DB as Supabase DB
    participant A as Admin (/admin)
    participant Auth as Supabase Auth Admin

    U->>API: POST /api/auth/recovery-request
    API->>DB: Insert ticket (status: pending)
    API-->>U: { referenceCode: "PX-REC-4821", statusToken }

    A->>API: GET /api/admin/recovery-requests
    API->>DB: Fetch tickets + candidate profile match
    API-->>A: Pending tickets list

    A->>API: POST /api/admin/recovery-requests/:id/resolve
    API->>Auth: generateLink(recovery) OR updateUserById(email)
    API->>DB: Update ticket status + insert audit log
    API-->>A: Action complete (one-time link / confirmation)
```

---

## 4. Database Schema
Migration: `supabase/migrations/20261206010000_account_recovery_isolated.sql`

1. **`public.profiles.role`**:
   - Aligned `profiles_role_check`: `CHECK (role IN ('user', 'merchant', 'admin', 'payer', 'normal_user'))`.
   - Protected by `prevent_client_role_escalation()` trigger so only `service_role` may assign elevated roles.
2. **`public.account_recovery_requests`**:
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `reference_code TEXT UNIQUE NOT NULL` (e.g. `PX-REC-XXXX`)
   - `status_token_hash TEXT NOT NULL` (SHA-256 hash of check token)
   - `request_type TEXT NOT NULL CHECK (request_type IN ('forgot_password', 'lost_email', 'forgot_email'))`
   - `identifier_hint TEXT NOT NULL` (email, phone, or wallet address entered by user)
   - `wallet_address TEXT` (optional EVM / Hedera ID for ownership verification)
   - `contact_channel TEXT NOT NULL CHECK (contact_channel IN ('in_app', 'email', 'phone', 'telegram'))`
   - `contact_value TEXT`
   - `user_note TEXT`
   - `matched_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL`
   - `status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'approved', 'rejected', 'completed'))`
   - `assigned_to_email TEXT`
   - `resolution_action TEXT` (`generate_recovery_link`, `update_email`, `send_masked_hint`, `reject`)
   - `resolution_message TEXT` (safe message shown to user when checking status)
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
3. **`public.account_recovery_audit_log`**:
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `request_id UUID NOT NULL REFERENCES public.account_recovery_requests(id) ON DELETE CASCADE`
   - `actor_email TEXT NOT NULL`
   - `actor_role TEXT NOT NULL CHECK (actor_role IN ('admin'))`
   - `action TEXT NOT NULL`
   - `details JSONB NOT NULL DEFAULT '{}'::jsonb`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
4. **RLS**: Enabled on both tables with **no** public `SELECT`/`INSERT` policies — all reads/writes go through Next.js server routes using `getRecoveryAdminClient()`.

---

## 5. Implementation Files

### Backend & Database
- `supabase/migrations/20261206010000_account_recovery_isolated.sql` — tables, role check alignment, RLS, escalation trigger.
- `dashboard/lib/server/recovery.ts` — `verifyRecoveryOperator` (`profiles.role === 'admin'`), reference code generator, token hashing, rate-limit helper, masked email/phone formatter.
- `dashboard/app/api/auth/recovery-request/route.ts` — `POST` (create ticket) & `GET` (check ticket status by `referenceCode` + `statusToken`).
- `dashboard/app/api/admin/recovery-requests/route.ts` — `GET` (list tickets for `admin`).
- `dashboard/app/api/admin/recovery-requests/[id]/resolve/route.ts` — `POST` (generate recovery link, update email, send masked hint, or reject + write audit log).

### Frontend UI
- `dashboard/app/auth/page.tsx` — **"Forgot password or email? Contact Admin"** entry on Sign In, opening the Recovery & Support modal (`AccountRecoveryModal.tsx`: Self-Service Reset, Ask Admin, Check Ticket Status).
- `dashboard/app/auth/reset-password/page.tsx` — password reset landing page for Supabase recovery links.
- `dashboard/app/admin/page.tsx` & `dashboard/components/admin/RecoveryQueuePanel.tsx` — `admin`-gated Recovery & Support tab and Recovery Queue UI.

### Security Guardrails
- **No account enumeration:** Public `POST` and `GET` endpoints never reveal whether an email/phone exists in `auth.users`.
- **Rate limiting:** Throttle `POST /api/auth/recovery-request` per IP.
- **No plaintext passwords:** Admins only issue one-time recovery links, masked hints, or verified email updates — never plaintext passwords.
- **Strict Admin Gating:** Recovery endpoints verify a Supabase Auth Bearer JWT and require `public.profiles.role === 'admin'`.
- **Audit trail:** Every admin action is logged in `account_recovery_audit_log` with `actor_role: 'admin'`.

---

## 6. Verification Plan
1. Unit tests (`test/unit/auth_redirect_config.test.ts`) for `verifyRecoveryOperator`, `/api/admin/recovery-requests`, `/api/admin/recovery-requests/[id]/resolve`, and redirect helpers.
2. `npx tsc --noEmit --incremental false` & `npm run build` in `dashboard/`.
3. End-to-end check: submit ticket on `/auth` → view & resolve as `admin` in `/admin` → check ticket status on `/auth` → complete password reset on `/auth/reset-password`.
