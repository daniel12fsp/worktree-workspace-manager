import * as path from "node:path";
import { BareRepository } from "./model";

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
