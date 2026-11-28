# Validate mixed worktrees

Keep **Validation Guide (keep first)** at the top of Explorer. This non-Git folder keeps the first workspace root stable while switching the regular worktrees.

1. Open **Terminals by Worktree**. Confirm `regular-project` groups the `main` and `feature` checkouts, and `be-project` groups `be-1` and `be-2`.
2. Open an embedded terminal in `main`. Run `export WTWM_CHECK=main` and `git branch --show-current`.
3. Right-click the `feature` worktree and choose **Select Worktree**. Explorer should show `regular-feature` and hide `regular-project`. The `main` terminal should still be listed. Select it and run `echo "$WTWM_CHECK"`: it should print `main`, without revealing that checkout in Explorer.
4. Right-click the `main` worktree and choose **Select Worktree** to reverse the switch. Select `be-1`, then `be-2`, to confirm bare worktree focus still works.
5. Optional: Right-click the `regular-project` group and choose **Create Bare Copy…**. Confirm that the branch backup warning appears. Cancel once, then retry with a new sibling folder (the default is `regular-project-bare`). After the copy passes verification, VS Code should reload with the new bare repository in Explorer alongside the original. From its `checkout` worktree, run `git branch --list local-only` and `git tag --list fixture-v1` to verify those local refs. The original repository should still be a regular checkout and `git status --short` there should be empty.
