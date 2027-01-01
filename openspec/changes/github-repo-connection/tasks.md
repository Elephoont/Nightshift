## 1. Settings and grants

- [x] Persist default-off Settings opt-in and expose it in the GitHub settings panel.
- [x] Persist and validate one editable owner/repository grant per routine. Check widening on agent creation, editing and undo. Require a fresh grant for user duplicates and agent-created children.
- [x] Connect the request layer to live opt-in, routine grant and token accessors.

## 2. Requests

- [x] Register the app-side tool only for eligible routines. Expose only the fixed operations and validate the tool arguments.
- [x] Implement the app-side request layer for repository metadata, branches, issues, comments, pull requests, files, reviews, check runs and commit statuses, issue/comment/PR writes, the fixed GraphQL draft transition, and SHA-pinned merges.
- [x] Bound GitHub responses, refuse redirects, recheck access before each outbound call, and sanitize credential errors and results.

## 3. Verification and rollout

- [ ] Verify bounded tool results, pagination, state validation and the configured repository in the routine permissions summary.
- [x] Run mock transport coverage and verify opt-in persistence, grant creation and retargeting on every agent route, default-off tool exposure, current-grant enforcement and existing GitHub polling.
- [x] Run preinstall and confirm 1.18.17 starts after routines are idle.
- [x] Verify the 1.18.18 preinstall and idle restart before requesting a live grant.
- [x] Verify the 1.18.19 preinstall and idle restart, including REST issue markers, draft and mergeability fields, SHAs on long refs, and incomplete body warnings.
- [x] Verify 20-item comment and file pages, bounded continuation, omitted patch feedback, and grant enforcement in mock tests and 1.18.20 preinstall.
- [ ] Verify exact long-filename recovery from a shortened 20-file page and patch reconstruction in preinstall.
- [ ] Verify a live grant through the approval flow while preserving existing connections.
- [ ] Hand off documentation implications and archive after implementation is verified.

## 4. Follow-up slices

- [ ] Add labels, milestones, review writes, branches and contents management.
- [ ] Add releases, rulesets, Actions and repository settings.
- [ ] Implement explicit approval for repository deletion, transfer, archiving, rename and visibility changes, and changes to collaborators, deploy keys, webhooks and secrets.
