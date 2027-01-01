# Tasks

- [x] Define and test stable path-and-byte digests for the private snapshot before preinstall and before install. Exclude generated runtime, dependencies and test evidence.
- [x] Carry the source digest, attempt ID, version and passing test outcome into the existing update notice after restart. Cover failed, interrupted and no-test attempts with installer fixtures.
- [x] Build the deterministic asset from that snapshot using a recorded tracked path list. Record version, attempt, snapshot digest and asset SHA-256. Installer fixtures verify deterministic bytes, changed and missing input rejection, and retention after restart. Staged smoke remains pending.
- [ ] Stage the exact asset bytes into an isolated directory and record smoke outcome against that digest.
- [ ] Carry evidence across restart and expose a bounded handoff. Verify missing inputs, changed bytes, smoke failure and rollback never yield publication-ready evidence.
- [ ] Verify the candidate from an authorized clean checkout by reproducing both digests and checking the linked smoke, test attempt and restart. Record the verification result before archiving.
