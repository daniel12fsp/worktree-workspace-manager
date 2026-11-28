import * as path from "node:path";
import * as os from "node:os";
import * as vscode from "vscode";
import { WORKTREE_COLOR_PALETTE } from "./constants";
import { formatErrorMessage } from "./errorMessage";
import { log, logError } from "./logger";
import { profileAsync } from "./performance";
import {
  modelState,
  ensureConfiguredColorsForWorktrees,
  workspaceFoldersSignature,
  parseWorktreePorcelain,
} from "./modelHelpers";
import { registeredRepositoryPaths } from "./repositoryRegistry";
import { discoverRepository, readWorktreeList } from "./repositoryDiscovery";
export {
  normalizeConfiguredRepositoryPath,
  resolveGitDir,
} from "./repositoryDiscovery";
export interface BareRepository {
  readonly configPath: string;
  readonly fsPath: string;
  readonly gitDir: string;
  readonly label: string;
  readonly kind?: "bare" | "regular";
}
export interface Worktree {
  readonly repo: BareRepository;
  readonly path: string;
  readonly head?: string;
  readonly branch?: string;
  readonly locked?: string | true;
  readonly prunable?: string | true;
  readonly name: string;
  readonly color: string;
  readonly colorKey: string;
}
export function isMainCheckout(worktree: Worktree): boolean {
  return (
    worktree.repo.kind === "regular" &&
    path.resolve(worktree.path) === path.resolve(worktree.repo.fsPath)
  );
}

export interface WorktreeColorConfig {
  readonly color: string;
}
export type WorktreeColors = Partial<Record<string, WorktreeColorConfig>>;
export const palette = WORKTREE_COLOR_PALETTE;
export function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export async function getWorkspaceRepositories(): Promise<BareRepository[]> {
  const signature = workspaceFoldersSignature();
  if (modelState.repositoriesCache?.signature === signature)
    return modelState.repositoriesCache.repos;
  if (
    modelState.repositoriesPromise &&
    modelState.repositoriesPromiseSignature === signature
  ) {
    return modelState.repositoriesPromise;
  }

  const version = modelState.cacheVersion;
  const promise = profileAsync("model.getWorkspaceRepositories", async () => {
    const candidates = new Map<string, string | undefined>();
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      candidates.set(folder.uri.fsPath, folder.name);
    }
    for (const registered of registeredRepositoryPaths()) {
      if (!candidates.has(registered)) candidates.set(registered, undefined);
    }
    const entries = await Promise.all(
      [...candidates].map(([fsPath, label]) =>
        discoverRepository(fsPath, label),
      ),
    );

    const repos: BareRepository[] = [];
    const seen = new Set<string>();
    for (const repo of entries) {
      if (!repo) continue;
      const key = path.resolve(repo.gitDir);
      if (seen.has(key)) continue;
      seen.add(key);
      repos.push(repo);
    }
    log("workspace repositories discovered", { count: repos.length });
    if (
      version === modelState.cacheVersion &&
      signature === workspaceFoldersSignature()
    ) {
      modelState.repositoriesCache = { signature, repos };
    }
    return repos;
  }).finally(() => {
    if (modelState.repositoriesPromise === promise) {
      modelState.repositoriesPromise = undefined;
      modelState.repositoriesPromiseSignature = undefined;
    }
  });

  modelState.repositoriesPromise = promise;
  modelState.repositoriesPromiseSignature = signature;
  return promise;
}

export async function listWorktrees(repo: BareRepository): Promise<Worktree[]> {
  return profileAsync(
    "model.listWorktrees",
    async () => {
      const worktrees = parseWorktreePorcelain(
        await readWorktreeList(repo.gitDir),
        repo,
      );
      log("listed worktrees", { repo: repo.label, count: worktrees.length });
      return worktrees;
    },
    { repo: repo.label },
  );
}

export async function listAllWorktrees(): Promise<
  Map<BareRepository, Worktree[]>
> {
  const signature = workspaceFoldersSignature();
  if (modelState.worktreesCache?.signature === signature)
    return modelState.worktreesCache.all;
  if (
    modelState.worktreesPromise &&
    modelState.worktreesPromiseSignature === signature
  ) {
    return modelState.worktreesPromise;
  }

  const version = modelState.cacheVersion;
  const promise = profileAsync("model.listAllWorktrees", async () => {
    const repos = await getWorkspaceRepositories();
    const entries = await Promise.all(
      repos.map(async (repo) => {
        try {
          return [repo, await listWorktrees(repo)] as const;
        } catch (error: unknown) {
          logError("failed to list worktrees", {
            repo: repo.configPath,
            error,
          });
          void vscode.window.showWarningMessage(
            `Failed to list worktrees for ${repo.configPath}: ${formatErrorMessage(error)}`,
          );
          return [repo, [] as Worktree[]] as const;
        }
      }),
    );
    const all = new Map(entries);
    void ensureConfiguredColorsForWorktrees(all).catch((error: unknown) => {
      logError("failed to populate worktree colors", { error });
    });
    if (
      version === modelState.cacheVersion &&
      signature === workspaceFoldersSignature()
    ) {
      modelState.worktreesCache = { signature, all };
    }
    return all;
  }).finally(() => {
    if (modelState.worktreesPromise === promise) {
      modelState.worktreesPromise = undefined;
      modelState.worktreesPromiseSignature = undefined;
    }
  });

  modelState.worktreesPromise = promise;
  modelState.worktreesPromiseSignature = signature;
  return promise;
}

export * from "./modelHelpers";
