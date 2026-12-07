# ROVAN Hosting — Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Single-Admin Isolation**: Only a verified Google Sign-In user whose email matches `kckeddy01@gmail.com` (`email_verified == true`) or who holds a verified `/admins/{uid}` record can read or mutate management collections (`websites`, `deployments`, `domains`, `settings`, `backups`).
2. **Ownership Integrity**: Every document in `websites`, `deployments`, `domains`, `settings`, and `backups` must carry `ownerUid == request.auth.uid` on creation, and `ownerUid` + `createdAt` are immutable across updates.
3. **Referential Integrity**: Every `Deployment` and `DomainMapping` must reference an existing `/websites/{websiteId}` owned by the same `request.auth.uid` (`exists()` / `get()`).
4. **Temporal Integrity**: `createdAt == request.time` on create; `updatedAt == request.time` on update.
5. **Strict Schema & Bounds**: Every document enforces `keys().hasAll(...)` and `keys().hasOnly(...)` with strict string `.size()` limits and regex ID validation (`^[a-zA-Z0-9_\-]+$`).
6. **Terminal State Locking**: A `Deployment` in terminal state (`success` or `error`) cannot be mutated back by standard updates (except verified admin recovery).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated read/write**: `{ name: "rogue" }` with `auth = null` -> `PERMISSION_DENIED`.
2. **Non-admin verified Google user**: `{ name: "site", ownerUid: "other-uid" }` with `email = "attacker@gmail.com", email_verified = true` -> `PERMISSION_DENIED`.
3. **Email spoofing (unverified email)**: `email = "kckeddy01@gmail.com", email_verified = false` -> `PERMISSION_DENIED`.
4. **Self-assigned admin escalation**: writing `/admins/attackerUid` with `{ uid: "attackerUid", email: "attacker@gmail.com", role: "admin" }` -> `PERMISSION_DENIED`.
5. **Shadow field injection on create**: Website payload containing undocumented `"isAdminOverride": true` -> `PERMISSION_DENIED`.
6. **Shadow field injection on update**: Website update modifying `"ownerUid"` alongside `"poweredByRovan"` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Document ID `"a".repeat(200)` or `"../../etc/passwd"` -> `PERMISSION_DENIED`.
8. **Orphaned Deployment**: Creating `/deployments/dep1` with nonexistent `websiteId: "missing"` -> `PERMISSION_DENIED`.
9. **Orphaned Domain**: Creating `/domains/dom1` with nonexistent `websiteId: "missing"` -> `PERMISSION_DENIED`.
10. **String size / Denial of Wallet attack**: Website `seoDescription` exceeding 300 chars or `name` exceeding 120 chars -> `PERMISSION_DENIED`.
11. **Timestamp spoofing**: Creating Website with client-forged `createdAt: "2020-01-01T00:00:00Z"` instead of server `request.time` -> `PERMISSION_DENIED`.
12. **Blanket list scraping by non-admin**: `list` query on `/websites` or `/domains` without verified admin + `ownerUid` filter -> `PERMISSION_DENIED`.
