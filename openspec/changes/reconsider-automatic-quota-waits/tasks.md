## 1. Implementation and verification

- [x] Record the provider for quota waits and keep legacy waits eligible for reconsideration.
- [x] Reconsider eligible Automatic waits through the existing scheduler and check quota after refresh.
- [x] Add regressions for startup readiness, the first reset, and protected waits.
- [x] Verify the initial 1.18.25 preinstall and idle install (306 passed, 1 skipped, attempt 2027-01-01T091726-37ed98a7).
- [ ] Verify recovery from an inconclusive Codex startup check, including protected waits and repeated failures, in the 1.18.26 preinstall and idle install.
- [ ] Archive the change after verification.
