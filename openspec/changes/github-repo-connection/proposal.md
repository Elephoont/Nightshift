## Why

The saved GitHub token supports polling for repository events. A chosen routine should also be able to manage one explicitly approved repository with that token.

## What changes

Add a default-off Settings opt-in and an editable, approved owner/repository grant per routine. The first slice covers repository metadata, branches, issues and issue comments, pull requests, changed files, reviews, checks, and commit statuses. It supports creating and updating issues, comments and pull requests, marking a draft ready through a fixed GraphQL operation, and merging at the observed head SHA.

Keep GitHub tool results within an aggregate budget, retain issue and pull request decision fields when shortening, warn before body rewrites, report pagination, and let routines filter issues and pull requests by state. Show the granted repository in routine permission summaries. Prioritize comment bodies and pull file patches above incidental metadata. Add bounded read-only continuation and report patches omitted by GitHub.

Extend coverage in later slices to full repository management. Sensitive operations require explicit approval and are outside the first slice. The app sends authenticated requests and retains the token.

## Impact

Update Settings, routine editing and persistence, permission widening, and the app-side tool registry. The README should document the opt-in, grant approval, available operations and token permission errors after verification. After installation, a routine gets its grant through the existing approval flow.
