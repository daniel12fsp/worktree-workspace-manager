import { useVsCode } from "../hooks/useVsCode";
import { createWorkspaceLabel } from "../../src/workspaceMessages";

interface Props {
  message: string;
  showCreateWorkspace?: boolean;
}

export function Welcome({ message, showCreateWorkspace }: Props) {
  const vscode = useVsCode();

  return (
    <div className="welcome">
      <strong>{message}</strong>
      {showCreateWorkspace && (
        <button
          onClick={() => {
            vscode.postMessage({ type: "createWorkspace" });
          }}
        >
          {createWorkspaceLabel}
        </button>
      )}
      <button
        onClick={() => {
          vscode.postMessage({ type: "openMenu" });
        }}
      >
        Open Worktree Manager Menu
      </button>
    </div>
  );
}
