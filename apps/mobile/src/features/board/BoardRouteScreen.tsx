import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  buildBoardViewModel,
  isBoardFilterActive,
  toggleEpicFilter,
  toggleTagSpecTerm,
  type BoardCardViewModel,
  type BoardColumnViewModel,
  type BoardViewModel,
} from "@t3tools/client-runtime/state/todo-board-view";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { AppBar } from "../../components/ui/AppBar";
import { EmptyState } from "../../components/ui/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { todoBoard } from "../../state/todoBoard";
import { classifyTodoBoardFailure } from "@t3tools/client-runtime/state/todo-board-status";
import { boardFailureMessage } from "./boardStatus";
import {
  BoardFilterStrip,
  EMPTY_BOARD_FILTER_STATE,
  type BoardFilterState,
} from "./BoardFilterStrip";

type BoardRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly cwd: string;
  readonly projectName?: string;
}>;

export function BoardRouteScreen(props: BoardRouteScreenProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const { environmentId: routeEnvironmentId, cwd, projectName } = props.route.params;
  const environmentId = EnvironmentId.make(routeEnvironmentId);
  const title = projectName !== undefined && projectName.length > 0 ? projectName : gt`Board`;
  const boardAtom = useMemo(
    () => todoBoard.subscribe({ environmentId, input: { cwd } }),
    [environmentId, cwd],
  );
  const boardResult = useAtomValue(boardAtom);
  const refreshBoard = useAtomRefresh(boardAtom);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [filter, setFilter] = useState<BoardFilterState>(EMPTY_BOARD_FILTER_STATE);

  const failure = boardResult._tag === "Failure" ? boardResult.cause : null;
  const snapshot = boardResult._tag === "Success" ? boardResult.value : null;
  const viewModel = useMemo(
    () =>
      snapshot === null
        ? null
        : buildBoardViewModel(snapshot, {
            tag: null,
            sort: "updated-desc" as const,
            tagSpec: filter.tagSpec,
            query: filter.query,
            epic: filter.epic,
          }),
    [snapshot, filter],
  );
  const handleFilterQueryChange = useCallback(
    (query: string) => setFilter((current) => ({ ...current, query })),
    [],
  );
  const handleFilterToggleTerm = useCallback(
    (term: string) =>
      setFilter((current) => ({ ...current, tagSpec: toggleTagSpecTerm(term, current.tagSpec) })),
    [],
  );
  const handleFilterToggleEpic = useCallback(
    (epic: string) =>
      setFilter((current) => ({ ...current, epic: toggleEpicFilter(epic, current.epic) })),
    [],
  );
  const handleFilterClear = useCallback(() => setFilter(EMPTY_BOARD_FILTER_STATE), []);
  const selectedCard =
    viewModel === null || selectedIssueId === null
      ? null
      : (viewModel.columns
          .flatMap((column) => column.cards)
          .find((card) => card.issue.id === selectedIssueId) ?? null);

  const handleBack = useCallback(() => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    }
  }, [navigation]);
  const handleDeselect = useCallback(() => setSelectedIssueId(null), []);

  const headerSubtitle = snapshot?.root ?? null;
  const todoFolder = ".todo";

  let body: ReactNode;
  if (failure !== null && snapshot === null) {
    body =
      classifyTodoBoardFailure(failure) === "bootstrap" ? (
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState title={gt`No ${{ todoFolder }} board resolves here.`} detail={cwd} />
        </View>
      ) : (
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            title={gt`Board unavailable`}
            detail={boardFailureMessage(failure, m)}
            actionLabel={gt({ context: "button that reloads the board" })`Retry`}
            onAction={refreshBoard}
          />
        </View>
      );
  } else if (viewModel === null) {
    body = <LoadingScreen message={gt`Loading board...`} messagePlacement="above-spinner" />;
  } else {
    const totalCards = viewModel.columns.reduce((count, column) => count + column.cards.length, 0);
    const filterHidesEverything = totalCards === 0 && isBoardFilterActive(filter);
    body = (
      <View className="flex-1">
        <BoardFilterStrip
          epics={viewModel.epics}
          commonTags={viewModel.commonTags}
          filter={filter}
          onQueryChange={handleFilterQueryChange}
          onToggleTerm={handleFilterToggleTerm}
          onToggleEpic={handleFilterToggleEpic}
          onClear={handleFilterClear}
        />
        {filterHidesEverything ? (
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState
              title={gt`No matching issues`}
              detail={gt`No issues match the current filters.`}
              actionLabel={gt`Clear filters`}
              onAction={handleFilterClear}
            />
          </View>
        ) : (
          <BoardSurface
            environmentId={environmentId}
            cwd={cwd}
            viewModel={viewModel}
            selectedCard={selectedCard}
            onSelect={setSelectedIssueId}
            onDeselect={handleDeselect}
          />
        )}
      </View>
    );
  }

  return (
    <View className="flex-1 bg-screen">
      <AppBar title={title} subtitle={headerSubtitle} hideBottomBorder onBack={handleBack} />
      {body}
    </View>
  );
}

function BoardSurface(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly viewModel: BoardViewModel;
  readonly selectedCard: BoardCardViewModel | null;
  readonly onSelect: (issueId: string) => void;
  readonly onDeselect: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingVertical: 12,
          paddingRight: 32,
          gap: 12,
        }}
      >
        {props.viewModel.columns.map((column) => (
          <BoardColumn
            key={column.status}
            column={column}
            selectedIssueId={props.selectedCard?.issue.id ?? null}
            onSelect={props.onSelect}
          />
        ))}
      </ScrollView>
      {props.selectedCard !== null ? (
        <BoardDetail
          environmentId={props.environmentId}
          cwd={props.cwd}
          card={props.selectedCard}
          onClose={props.onDeselect}
          bottomInset={insets.bottom}
        />
      ) : null}
    </View>
  );
}

function BoardColumn(props: {
  readonly column: BoardColumnViewModel;
  readonly selectedIssueId: string | null;
  readonly onSelect: (issueId: string) => void;
}) {
  return (
    <View className="w-72 gap-2">
      <View className="flex-row items-center gap-2 px-1">
        <Text className="flex-1 text-sm font-t3-bold text-foreground-muted">
          {props.column.label}
        </Text>
        <Text className="text-sm text-foreground-tertiary">{props.column.cards.length}</Text>
      </View>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
      >
        {props.column.cards.map((card) => (
          <BoardCard
            key={card.issue.id}
            card={card}
            selected={card.issue.id === props.selectedIssueId}
            onPress={() => props.onSelect(card.issue.id)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function BoardCard(props: {
  readonly card: BoardCardViewModel;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { card } = props;
  const blockers = card.blockedBy.map((blocker) => blocker.title).join(", ");
  const tint =
    card.tinted && card.hue !== null
      ? { backgroundColor: `hsla(${card.hue}, 65%, 50%, 0.14)` }
      : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${card.issue.title}, ${card.statusLabel}`}
      onPress={props.onPress}
      className={cn(
        "rounded-xl border bg-card p-3",
        props.selected ? "border-primary" : "border-border",
      )}
      style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1, ...tint })}
    >
      <View className="flex-row items-start gap-2">
        <Text
          className="min-w-0 flex-1 text-sm font-t3-medium leading-snug text-foreground"
          numberOfLines={3}
        >
          {card.issue.title}
        </Text>
        {card.badge !== null ? (
          <Text
            className={cn(
              "rounded-full px-1.5 text-[10px] font-t3-bold leading-4",
              card.badge === "human" ? "bg-danger text-white" : "bg-warning text-foreground",
            )}
          >
            ?
          </Text>
        ) : null}
        <Text aria-label={card.statusLabel} className="text-sm leading-4 text-foreground-muted">
          {card.glyph}
        </Text>
      </View>
      {card.blockedBy.length > 0 ? (
        <Text className="mt-1 text-xs text-foreground-tertiary" numberOfLines={1}>
          {gt`blocked by ${{ blockers }}`}
        </Text>
      ) : null}
    </Pressable>
  );
}

function BoardDetail(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly card: BoardCardViewModel;
  readonly onClose: () => void;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card, cwd, environmentId } = props;
  const issueId = card.issue.id;
  const bodyAtom = useMemo(
    () => todoBoard.issueBody({ environmentId, input: { cwd, id: issueId } }),
    [environmentId, cwd, issueId],
  );
  const bodyResult = useAtomValue(bodyAtom);
  const body = bodyResult._tag === "Success" ? (bodyResult.value.body ?? "") : "";
  const tags = card.issue.tags.join(", ");
  const styles = useMarkdownPreviewStyles();
  const onLinkPress = useCallback((href: string) => {
    void tryOpenExternalUrl(href, "markdown-link");
  }, []);
  return (
    <View
      className="max-h-[45%] border-t border-border bg-card"
      style={{ paddingBottom: Math.max(props.bottomInset, 12) }}
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        <View className="flex-row items-start gap-2">
          <Text className="min-w-0 flex-1 text-base font-t3-bold text-foreground" numberOfLines={2}>
            {card.issue.title}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Close issue details`}
            hitSlop={8}
            onPress={props.onClose}
          >
            <Text className="text-sm text-foreground-muted">
              <T context="button that closes the issue details">Close</T>
            </Text>
          </Pressable>
        </View>
        <Text className="text-sm text-foreground-muted">
          {card.glyph} {card.statusLabel}
        </Text>
        {card.issue.tags.length > 0 ? (
          <Text className="text-sm text-foreground-muted">{gt`Tags: ${{ tags }}`}</Text>
        ) : null}
        {card.parent !== null ? (
          <Text className="text-sm text-foreground-muted">
            {gt`Part of: ${{ parent: card.parent.title }}`}
          </Text>
        ) : null}
        {card.blockedBy.map((blocker) => (
          <Text key={blocker.id} className="text-sm text-foreground-muted">
            {gt`Blocked by: ${{ blocker: blocker.title }}`}
          </Text>
        ))}
        {bodyResult._tag === "Failure" ? (
          <Text className="text-sm text-foreground-muted">
            {boardFailureMessage(bodyResult.cause, m)}
          </Text>
        ) : null}
        {body.length > 0 ? (
          <SelectableMarkdownText
            markdown={body}
            textStyle={styles.nativeTextStyle}
            onLinkPress={onLinkPress}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}
