## 1. Implementation and verification

- [x] Record the provider for quota waits and keep legacy waits eligible for reconsideration.
- [x] Reconsider eligible Automatic waits through the existing scheduler and check quota after refresh.
- [x] Add regressions for startup readiness, the first reset, and protected waits.
- [x] Verify the initial 1.18.25 preinstall and idle install (306 passed, 1 skipped, attempt 2027-01-01T091726-37ed98a7).
- [x] Verify the 1.18.26 preinstall and idle install (307 passed, 0 failed, 1 skipped). The notice reports aggregate outcomes.
- [ ] Archive the change after verification.
