import * as path from "node:path";
import { BareRepository } from "./model";

export function bareCloneSetupScript(
  remoteUrl: string,
  repoPath: string,
): string {
  return [
    "# Copy and paste this code to terminal",
    `mkdir -p ${shellQuote(repoPath)}`,
    `cd ${shellQuote(repoPath)}`,
    `git clone --bare ${shellQuote(remoteUrl)} .bare`,
    `git --git-dir=.bare config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'`,
    `echo 'gitdir: .bare' > .git`,
    "",
  ].join("\n");
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function inferRepositoryRootName(remoteUrl: string): string {
  const trimmed = remoteUrl.trim().replace(/[\\/]+$/, "");
  const last =
    trimmed
      .split(/[\\/:]/)
      .filter(Boolean)
      .pop() ?? "repository";
  return last.endsWith(".git") ? last.slice(0, -".git".length) : last;
}

export function defaultWorktreeParent(repo: BareRepository): string {
  return path.resolve(repo.gitDir) ===
    path.resolve(path.join(repo.fsPath, ".bare"))
    ? repo.fsPath
    : path.dirname(repo.fsPath);
}

export function workspaceFileParent(repoPath: string): string {
  return path.basename(repoPath) === ".bare"
    ? path.dirname(path.dirname(repoPath))
    : path.dirname(repoPath);
}

export function workspaceFileBaseName(repoLabel: string): string {
  return repoLabel.endsWith(".git")
    ? repoLabel.slice(0, -".git".length)
    : repoLabel;
}
