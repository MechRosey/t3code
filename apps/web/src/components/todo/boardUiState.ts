import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { msg, type Msg } from "gt-react";
import { useState } from "react";

import {
  isBoardSortOrder,
  type BoardSortOrder,
} from "@t3tools/client-runtime/state/todo-board-view";
import { useStableCallback } from "../../hooks/useStableCallback";

export type BoardViewKind = "columns" | "archive";

export type BoardDrawerMode = "normal" | "full";

export const BOARD_VIEW_OPTIONS: ReadonlyArray<{
  readonly value: BoardViewKind;
  readonly label: string | Msg;
}> = [
  { value: "columns", label: msg({ context: "board layout, tickets in status columns" })`Columns` },
  { value: "archive", label: msg({ context: "board layout, archived tickets" })`Archive` },
];

const DEFAULT_BOARD_VIEW: BoardViewKind = "columns";

const RETIRED_MAP_VIEW = "map";

const withoutRetiredView = (view: string): string =>
  view === RETIRED_MAP_VIEW ? DEFAULT_BOARD_VIEW : view;

const isBoardViewKind = (value: string): value is BoardViewKind =>
  BOARD_VIEW_OPTIONS.some((option) => option.value === value);

const DEFAULT_BOARD_DRAWER_MODE: BoardDrawerMode = "normal";

const isBoardDrawerMode = (value: string): value is BoardDrawerMode =>
  value === "normal" || value === "full";

export interface BoardUiState {
  readonly tag: string | null;
  readonly sort: BoardSortOrder;
  readonly dropHintDismissed: boolean;
  readonly view: BoardViewKind;
  readonly drawerMode: BoardDrawerMode;
  readonly tagSpec: string;
  readonly query: string;
  readonly epic: string;
}

export const DEFAULT_BOARD_UI_STATE: BoardUiState = {
  tag: null,
  sort: "updated-desc",
  dropHintDismissed: false,
  view: DEFAULT_BOARD_VIEW,
  drawerMode: DEFAULT_BOARD_DRAWER_MODE,
  tagSpec: "",
  query: "",
  epic: "",
};

const BoundedTag = Schema.String.check(Schema.isMaxLength(200));
const BoardUiStateSchema = Schema.Struct({
  tag: Schema.NullOr(BoundedTag),
  sort: Schema.String,
  dropHintDismissed: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  view: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOARD_VIEW))),
  drawerMode: Schema.String.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOARD_DRAWER_MODE)),
  ),
  tagSpec: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  query: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  epic: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});

const decodeBoardUiState = Schema.decodeUnknownOption(BoardUiStateSchema);

type UiStateStorage = Pick<Storage, "getItem" | "setItem">;

export function boardUiStorageKey(resolvedRoot: string): string {
  return `t3code:board-ui:${resolvedRoot}`;
}

function resolveStorage(storage: UiStateStorage | undefined): UiStateStorage | undefined {
  return storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
}

export function readBoardUiState(
  storage: UiStateStorage | undefined,
  resolvedRoot: string | null,
): BoardUiState {
  if (resolvedRoot === null || resolvedRoot.length === 0) return DEFAULT_BOARD_UI_STATE;
  try {
    const raw = resolveStorage(storage)?.getItem(boardUiStorageKey(resolvedRoot));
    if (!raw) return DEFAULT_BOARD_UI_STATE;
    const decoded = decodeBoardUiState(JSON.parse(raw));
    if (decoded._tag !== "Some") return DEFAULT_BOARD_UI_STATE;
    const { tag, sort, dropHintDismissed, drawerMode, tagSpec, query, epic } = decoded.value;
    const view = withoutRetiredView(decoded.value.view);
    if (!isBoardSortOrder(sort)) return DEFAULT_BOARD_UI_STATE;
    if (!isBoardViewKind(view)) return DEFAULT_BOARD_UI_STATE;
    if (!isBoardDrawerMode(drawerMode)) return DEFAULT_BOARD_UI_STATE;
    return { tag, sort, dropHintDismissed, view, drawerMode, tagSpec, query, epic };
  } catch {
    return DEFAULT_BOARD_UI_STATE;
  }
}

export function writeBoardUiState(
  storage: UiStateStorage | undefined,
  resolvedRoot: string | null,
  state: BoardUiState,
): void {
  if (resolvedRoot === null || resolvedRoot.length === 0) return;
  try {
    resolveStorage(storage)?.setItem(boardUiStorageKey(resolvedRoot), JSON.stringify(state));
  } catch {
    return;
  }
}

export function useBoardUiState(
  resolvedRoot: string | null,
): readonly [BoardUiState, (patch: Partial<BoardUiState>) => void] {
  const storage = typeof window === "undefined" ? undefined : window.localStorage;
  const [entry, setEntry] = useState<{
    readonly root: string | null;
    readonly state: BoardUiState;
  }>(() => ({ root: resolvedRoot, state: readBoardUiState(storage, resolvedRoot) }));
  const current =
    entry.root === resolvedRoot
      ? entry
      : { root: resolvedRoot, state: readBoardUiState(storage, resolvedRoot) };
  const update = useStableCallback((patch: Partial<BoardUiState>) => {
    setEntry((prev) => {
      const state =
        prev.root === resolvedRoot ? prev.state : readBoardUiState(storage, resolvedRoot);
      const next = { ...state, ...patch };
      writeBoardUiState(storage, resolvedRoot, next);
      return { root: resolvedRoot, state: next };
    });
  });
  if (current !== entry) {
    setEntry(current);
  }
  return [current.state, update];
}
