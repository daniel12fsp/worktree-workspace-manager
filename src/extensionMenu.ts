export function menuItems(
  hasSelectedWorktree: boolean,
  selectedIsMainCheckout = false,
  regularRepoPath?: string,
): { label: string; command: string; args?: string[] }[] {
  const worktreeActions = [
    { label: "Select Worktree", command: "worktreeManager.checkWorktree" },
    {
      label: "Open Terminal Here",
      command: "worktreeManager.openTerminalHere",
    },
    { label: "Change Color…", command: "worktreeManager.changeColor" },
    ...(selectedIsMainCheckout
      ? []
      : [
          {
            label: "Remove Worktree",
            command: "worktreeManager.removeWorktree",
          },
        ]),
  ];
  const repoActions = [
    {
      label: "Clone Git Repository…",
      command: "worktreeManager.cloneBareRepository",
    },
    {
      label: "Add Existing Git Repository…",
      command: "worktreeManager.addExistingBareRepository",
    },
    ...(regularRepoPath
      ? [
          {
            label: "Create Bare Copy…",
            command: "worktreeManager.transformInBareGit",
            args: [regularRepoPath],
          },
        ]
      : []),
    { label: "Add Worktree…", command: "worktreeManager.addWorktree" },
    {
      label: "Remove Git Repository",
      command: "worktreeManager.removeBareRepository",
    },
    { label: "Fetch", command: "worktreeManager.fetch" },
    { label: "Prune Stale", command: "worktreeManager.pruneStale" },
    { label: "Refresh", command: "worktreeManager.refresh" },
    {
      label: "Reset Worktree Excludes…",
      command: "worktreeManager.resetWorktreeExcludes",
    },
    {
      label: "Open Workspace File…",
      command: "worktreeManager.configureRepositories",
    },
  ];
  return hasSelectedWorktree
    ? [...worktreeActions, ...repoActions]
    : [...repoActions, ...worktreeActions];
}
