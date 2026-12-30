import type { ComponentProps } from "react";
import { DndContext } from "@dnd-kit/core";
import type { BoardCardViewModel } from "@t3tools/client-runtime/state/todo-board-view";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { BoardDraggableCard, useBoardDragSensors } from "./BoardCard";
import type { BoardDispatchProgress } from "./boardDrop.logic";

const renderedIssueIds = new Set<string>();

function cardModel(id: string): BoardCardViewModel {
  return {
    issue: {
      id,
      title: "A board card",
      status: "doing",
      created: "2026-09-24T00:00:00.000Z",
      updated: "2026-09-24T00:00:00.000Z",
      tags: [],
      epic: null,
      parentId: null,
      depth: 0,
      rootHue: null,
      markerPath: `.todo/issues/${id}.md`,
      archived: false,
      sections: {
        brief: { content: false },
        reading: { content: false, marker: false },
        doing: { content: false, marker: false },
        log: { content: false },
        openQuestions: { content: false, hasOpen: false, hasHumanOpen: false },
      },
      links: { blocks: [], relates: [] },
    },
    isRoot: true,
    hue: null,
    tinted: false,
    glyph: "▶",
    statusLabel: "Doing",
    colourClass: "",
    badge: null,
    badges: [],
    parent: null,
    blockedBy: [],
    blocks: [],
    children: [],
  };
}

function watchedCard(id: string) {
  const card = cardModel(id);
  const { issue } = card;
  const watched: BoardCardViewModel = Object.defineProperty(card, "issue", {
    get: () => {
      renderedIssueIds.add(id);
      return issue;
    },
  });
  return { id, card: watched };
}

const CARDS = ["aaa11-first", "bbb22-second", "ccc33-third"].map(watchedCard);

const NO_PROGRESS: Readonly<Record<string, BoardDispatchProgress>> = {};

const openIssue = () => {};

function BoardStyleColumn({
  cards,
  selectedIssueId,
  progressByIssueId,
}: {
  readonly cards: typeof CARDS;
  readonly selectedIssueId: string | null;
  readonly progressByIssueId: Readonly<Record<string, BoardDispatchProgress>>;
  readonly unrelatedRenderToken: number;
}) {
  const sensors = useBoardDragSensors();
  return (
    <DndContext sensors={sensors} onDragEnd={() => {}}>
      {cards.map(({ id, card }) => (
        <BoardDraggableCard
          key={id}
          card={card}
          progress={progressByIssueId[id] ?? null}
          selected={id === selectedIssueId}
          onOpen={openIssue}
        />
      ))}
    </DndContext>
  );
}

function takeRenderedIssueIds(): Array<string> {
  const taken = [...renderedIssueIds];
  renderedIssueIds.clear();
  return taken;
}

function column(props: Omit<ComponentProps<typeof BoardStyleColumn>, "cards">) {
  return <BoardStyleColumn cards={CARDS} {...props} />;
}

describe("board card re-render cost", () => {
  it("BoardDraggableCard_ParentRerenders_RerendersOnlyCardsWhoseOwnPropsChanged", async () => {
    const [first, second, third] = CARDS.map(({ id }) => id);
    takeRenderedIssueIds();
    await using screen = await render(
      column({ selectedIssueId: null, progressByIssueId: NO_PROGRESS, unrelatedRenderToken: 0 }),
    );
    expect(takeRenderedIssueIds().toSorted()).toEqual([first, second, third].toSorted());
    expect(screen.container.querySelectorAll("button")).toHaveLength(CARDS.length * 2);

    await screen.rerender(
      column({
        selectedIssueId: null,
        progressByIssueId: NO_PROGRESS,
        unrelatedRenderToken: 1,
      }),
    );
    expect(takeRenderedIssueIds()).toEqual([]);

    await screen.rerender(
      column({
        selectedIssueId: second!,
        progressByIssueId: NO_PROGRESS,
        unrelatedRenderToken: 2,
      }),
    );
    expect(takeRenderedIssueIds()).toEqual([second]);

    await screen.rerender(
      column({
        selectedIssueId: second!,
        progressByIssueId: { [third!]: "starting" },
        unrelatedRenderToken: 3,
      }),
    );
    expect(takeRenderedIssueIds()).toEqual([third]);
  });
});
