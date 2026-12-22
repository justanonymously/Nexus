# NEXUS Developer Mode — Firestore Security Specification (Phase 0)

## Data Invariants
1. **Strict Owner Isolation**: Every document lives under `/users/{userId}/...` and requires `request.auth != null`, `request.auth.token.email_verified == true`, and `request.auth.uid == userId`.
2. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` can never be mutated after creation. `createdAt == request.time` on create; `updatedAt == request.time` on update.
3. **No Shadow Fields**: Every `create` enforces `keys().hasAll(...) && keys().hasOnly(...)`; every `update` enforces `affectedKeys().hasOnly(...)` and re-validates via `isValid[Entity](incoming())`.
4. **Tamper-Resistant Audit Trail**: `/users/{userId}/devAuditLogs/{logId}` is strictly append-only (`allow update, delete: if false;`).
5. **Bounded Sizing (Anti Denial-of-Wallet)**: Every string and array enforces explicit size caps (`<= 4000` chars for summaries/prompts, `<= 40` items for arrays).
6. **ID Poisoning Guard**: Every single-document target validates `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).

## Dirty Dozen Adversarial Payloads
1. Unauthenticated read of `/users/alice/devProfile/meta` -> **DENIED**
2. Cross-user write by `bob` into `/users/alice/devTasks/t1` -> **DENIED**
3. Unverified email spoof (`email_verified: false`) writing `/users/alice/devCheckpoints/c1` -> **DENIED**
4. Shadow field injection (`{ ..., isAdmin: true }`) on `devProfile` create -> **DENIED**
5. Mutating `ownerId` on `devTask` update -> **DENIED**
6. Modifying or deleting an existing `devAuditLogs` entry -> **DENIED**
7. Poisoned document ID containing spaces/slashes or >128 chars -> **DENIED**
8. Unbounded 100KB string in `DevTask.prompt` -> **DENIED**
9. Oversized `affectedFiles` array (>40 entries) -> **DENIED**
10. Client-forged `createdAt` timestamp not equal to `request.time` -> **DENIED**
11. Unscoped `list` query by another user on `/users/alice/devTasks` -> **DENIED**
12. Invalid enum value (`status: 'hacked'`) on `DevTask` create/update -> **DENIED**
