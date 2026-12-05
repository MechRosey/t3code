import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { BoardOpenChildrenDialog } from "./BoardOpenChildrenDialog";
import type { OpenChildrenPrompt } from "./boardOpenChildren.logic";

const prompt: OpenChildrenPrompt = {
  issueId: "abc12-parent-ticket",
  status: "cancelled",
  parentId: null,
  children: [
    { id: "def34-first-child", title: "First child", status: "backlog" },
    { id: "ghi56-second-child", title: "Second child", status: "doing" },
  ],
  deeperOpenCount: 2,
};

describe("BoardOpenChildrenDialog", () => {
  it("lists the open children and sends the chosen mode once for all of them", async () => {
    const onChoose = vi.fn();
    const onClose = vi.fn();
    await using _screen = await render(
      <BoardOpenChildrenDialog prompt={prompt} onChoose={onChoose} onClose={onClose} />,
    );

    await expect.element(page.getByText("First child")).toBeVisible();
    await expect.element(page.getByText("Second child")).toBeVisible();
    await expect
      .element(page.getByText("Plus 2 more open tickets deeper in the tree."))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Deparent children" }));
    expect(onChoose).toHaveBeenLastCalledWith("deparent");

    await userEvent.click(page.getByRole("button", { name: "Close children" }));
    expect(onChoose).toHaveBeenLastCalledWith("close");

    await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
    expect(onClose).toHaveBeenCalled();
    expect(onChoose).toHaveBeenCalledTimes(2);
  });
});
