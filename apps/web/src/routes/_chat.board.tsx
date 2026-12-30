import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { SquareKanban } from "lucide-react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { BoardView } from "../components/todo/BoardView";
import {
  resolveBoardOrigin,
  resolveBoardPanelSwitch,
  writeStoredBoardOpenStyle,
} from "../components/todo/boardPanelSwitch";
import { isElectron } from "../env";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useRightPanelStore } from "../rightPanelStore";

export interface BoardSearch {
  readonly environmentId?: EnvironmentId;
  readonly cwd?: string;
  readonly threadId?: ThreadId;
}

export const Route = createFileRoute("/_chat/board")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => ({
    ...(typeof raw.environmentId === "string" && raw.environmentId
      ? { environmentId: raw.environmentId as EnvironmentId }
      : {}),
    ...(typeof raw.cwd === "string" && raw.cwd ? { cwd: raw.cwd.slice(0, 500) } : {}),
    ...(typeof raw.threadId === "string" && raw.threadId
      ? { threadId: raw.threadId as ThreadId }
      : {}),
  }),
  component: BoardRouteView,
});

function BoardRouteView() {
  const gt = useGT();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const project =
    projects.find(
      (candidate) =>
        (search.environmentId === undefined || candidate.environmentId === search.environmentId) &&
        (search.cwd === undefined || candidate.workspaceRoot === search.cwd),
    ) ?? null;
  const panelSwitchTarget = resolveBoardPanelSwitch(search, projects, threads);
  const origin = resolveBoardOrigin(search, projects, threads) ?? undefined;
  const environmentId = project?.environmentId ?? search.environmentId;
  const cwd = project?.workspaceRoot ?? search.cwd ?? null;
  const breadcrumbLabel =
    project?.title ?? (cwd !== null ? (cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd) : null);
  return (
    <div className="@container/board flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron} className="relative bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt`Board breadcrumb`}>
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">
              <T>Board</T>
            </h1>
          </WorkspaceBreadcrumbItem>
          {breadcrumbLabel !== null ? (
            <WorkspaceBreadcrumbItem className="shrink gap-1.5">
              <SquareKanban aria-hidden className="size-4 text-muted-foreground" />
              <span className="truncate">{breadcrumbLabel}</span>
            </WorkspaceBreadcrumbItem>
          ) : null}
        </WorkspaceBreadcrumb>
        <div className="min-w-0 flex-1" />
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-hidden">
        {environmentId !== undefined ? (
          <BoardView
            environmentId={environmentId}
            cwd={cwd ?? ""}
            origin={origin}
            onOpenInPanel={
              panelSwitchTarget === null
                ? undefined
                : () => {
                    writeStoredBoardOpenStyle("panel");
                    useRightPanelStore.getState().open(panelSwitchTarget.threadRef, "board");
                    void navigate({
                      to: panelSwitchTarget.routeTarget.to,
                      params: panelSwitchTarget.routeTarget.params,
                    });
                  }
            }
          />
        ) : (
          <div className="flex h-full items-center justify-center p-4">
            <p className="text-sm text-muted-foreground">
              <T>Open the board from a project that has one.</T>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
