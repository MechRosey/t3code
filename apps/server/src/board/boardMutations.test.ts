import { describe, expect, it } from "@effect/vitest";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { parseIssue, serializeIssue, type BoardIssue } from "./frontmatter.ts";
import {
  applyComment,
  applyDepthColour,
  applyLink,
  applyRollup,
  applyStatus,
  applyTag,
  assertDeparentDestinationsFree,
  assertStatusChildrenGuard,
  assertSubtreeClosed,
  BoardRuleError,
  nextRootHue,
  openSubtreeCloseOrder,
  planDeparentMoves,
} from "./mutations.ts";
import { findMarkerPath, readFixture } from "./fixtures.ts";

const issueIds = [
  "0f853-board-foundation",
  "6ba55-parser-fidelity",
  "d897a-byte-round-trip",
  "e20d1-status-target",
  "762b5-comment-target",
  "55041-tag-target",
  "64eb7-tag-remove-target",
  "67e0c-link-target",
  "890fa-link-destination",
  "4fbef-link-remove-target",
  "4110c-link-remove-destination",
  "e594b-rollup-child",
  "0fef4-rollup-grandchild",
  "e0ae5-archive-target",
  "df3cf-archive-child",
  "4b42b-epic-carrier",
] as const;

const knownIds = issueIds as readonly string[];

const NOW = "2026-09-20 12:00";

it.layer(NodeServices.layer)((it) => {
  const loadBefore = (id: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const markerPath = yield* findMarkerPath("board-before", id);
      const text = yield* fs.readFileString(markerPath);
      return parseIssue(text, id);
    });

  const goldenAfter = (verb: string, id: string) => readFixture(`after-${verb}/${id}/${id}.md`);

  const expectBytes = (actual: Buffer, expected: Buffer) => {
    expect(Buffer.compare(actual, expected)).toBe(0);
  };

  describe("status mutation equivalence", () => {
    it.effect("matches the skill's status byte output", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("e20d1-status-target");
        const next = applyStatus(parsed, { status: "doing" }, NOW);
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("status", "e20d1-status-target"),
        );
      }),
    );

    it.effect("matches the skill's status byte output for an issue carrying colour and epic", () =>
      Effect.gen(function* () {
        const bytes = yield* readFixture(
          "roundtrip/colour-epic/4b42b-epic-carrier/4b42b-epic-carrier.md",
        );
        const parsed = parseIssue(bytes.toString("utf8"), "4b42b-epic-carrier");
        const next = applyStatus(parsed, { status: "read" }, NOW);
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* readFixture(
            "after-special-colour-epic-status/4b42b-epic-carrier/4b42b-epic-carrier.md",
          ),
        );
      }),
    );

    it.effect("normalizes retired status input to the canonical name", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("e20d1-status-target");
        const next = applyStatus(parsed, { status: "do" }, NOW);
        expect(next.fm.status).toBe("doing");
      }),
    );

    it.effect("refuses a status outside the vocabulary", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("e20d1-status-target");
        expect(() => applyStatus(parsed, { status: "sideways" }, NOW)).toThrow(BoardRuleError);
      }),
    );

    it("refuses cancelling a parent with open direct children unless forced", () => {
      expect(() =>
        assertStatusChildrenGuard(
          "e594b",
          "cancelled",
          [
            { id: "0fef4", status: "backlog" },
            { id: "x", status: "done" },
          ],
          undefined,
        ),
      ).toThrow(BoardRuleError);
      expect(() =>
        assertStatusChildrenGuard("e594b", "cancelled", [{ id: "0fef4", status: "backlog" }], true),
      ).not.toThrow();
      expect(() =>
        assertStatusChildrenGuard(
          "e594b",
          "cancelled",
          [
            { id: "0fef4", status: "done" },
            { id: "x", status: "cancelled" },
          ],
          undefined,
        ),
      ).not.toThrow();
      expect(() =>
        assertStatusChildrenGuard(
          "e594b",
          "doing",
          [{ id: "0fef4", status: "backlog" }],
          undefined,
        ),
      ).not.toThrow();
    });
  });

  describe("refusal message parity", () => {
    it("names open subtree members with their statuses like the skill's archive refusal", () => {
      const refusal = () =>
        assertSubtreeClosed("e594b", [
          { id: "e594b-rollup-child", status: "backlog" },
          { id: "0fef4-rollup-grandchild", status: "done" },
          { id: "4b42b-epic-carrier", status: "read" },
        ]);
      expect(refusal).toThrow(BoardRuleError);
      expect(refusal).toThrow(
        "Cannot archive e594b - subtree has open issues:\n  e594b-rollup-child [backlog]\n  4b42b-epic-carrier [read]",
      );
    });

    it("keeps a closed subtree archivable", () => {
      expect(() =>
        assertSubtreeClosed("e0ae5", [
          { id: "e0ae5-archive-target", status: "done" },
          { id: "df3cf-archive-child", status: "cancelled" },
        ]),
      ).not.toThrow();
    });

    it("lists the canonical allowed statuses like the skill's status refusal", () => {
      const issue: BoardIssue = {
        fm: {
          id: "e20d1-status-target",
          title: "Status target",
          status: "backlog",
          created: "2026-09-20 12:00",
          updated: "2026-09-20 12:00",
          colour: undefined,
          epic: undefined,
          tags: [],
          links: { blocks: [], relates: [] },
        },
        body: "",
      };
      const refusal = () => applyStatus(issue, { status: "sideways" }, NOW);
      expect(refusal).toThrow(BoardRuleError);
      expect(refusal).toThrow(
        "Invalid status 'sideways'. Allowed: backlog, doing, read, blocked, done, cancelled.",
      );
    });

    it("names open direct children with their statuses like the skill's status refusal", () => {
      const refusal = () =>
        assertStatusChildrenGuard(
          "e594b",
          "cancelled",
          [{ id: "0fef4-rollup-grandchild", status: "backlog" }],
          undefined,
        );
      expect(refusal).toThrow(BoardRuleError);
      expect(refusal).toThrow(
        "Cannot set e594b to cancelled - it has open children:\n  0fef4-rollup-grandchild [backlog]\nUse -Force to override.",
      );
    });

    it("lets a parent go to done with open children", () => {
      const openChildren = [{ id: "0fef4-rollup-grandchild", status: "backlog" }];
      expect(() =>
        assertStatusChildrenGuard("e594b", "done", openChildren, undefined),
      ).not.toThrow();
    });
  });

  describe("open children resolution rules", () => {
    const FULL_PALETTE = [0, 60, 120, 180, 240, 300, 30, 90, 150, 210, 270, 330];

    it("orders the open members of a subtree deepest first and skips closed ones", () => {
      const order = openSubtreeCloseOrder([
        { rel: "p/a", status: "backlog" },
        { rel: "p/a/b/c", status: "doing" },
        { rel: "p/a/b", status: "done" },
        { rel: "p/d", status: "blocked" },
        { rel: "p/a/e", status: "read" },
      ]);

      expect(order).toEqual(["p/a/b/c", "p/a/e", "p/a", "p/d"]);
    });

    it("plans a move up one level for each open direct child only", () => {
      const members = [
        { rel: "a/b/c", status: "backlog" },
        { rel: "a/b/c/d", status: "backlog" },
        { rel: "a/b/x", status: "done" },
      ];

      expect(planDeparentMoves("a/b", members)).toEqual([{ fromRel: "a/b/c", toRel: "a/c" }]);
      expect(planDeparentMoves("a", [{ rel: "a/c", status: "doing" }])).toEqual([
        { fromRel: "a/c", toRel: "c" },
      ]);
    });

    it("refuses a deparent whose destination folder is already taken", () => {
      const moves = [
        { fromRel: "a/b/c", toRel: "a/c" },
        { fromRel: "a/b/d", toRel: "a/d" },
      ];

      expect(() => assertDeparentDestinationsFree(moves, new Set())).not.toThrow();
      expect(() => assertDeparentDestinationsFree(moves, new Set(["a/d"]))).toThrow(BoardRuleError);
      expect(() => assertDeparentDestinationsFree(moves, new Set(["a/d"]))).toThrow(
        "Cannot deparent a/b/d - a/d already exists.",
      );
    });

    it("picks the next root hue from the palette, then bisects the largest gap", () => {
      expect(nextRootHue([])).toBe(0);
      expect(nextRootHue([0])).toBe(60);
      expect(nextRootHue(FULL_PALETTE)).toBe(15);
      expect(nextRootHue([...FULL_PALETTE, 15])).toBe(45);
    });

    it("keeps colour present exactly when the issue is at depth 0", () => {
      const bare: BoardIssue = {
        fm: {
          id: "x",
          title: "X",
          status: "backlog",
          created: "2026-09-20 12:00",
          updated: "2026-09-20 12:00",
          colour: undefined,
          epic: undefined,
          tags: [],
          links: { blocks: [], relates: [] },
        },
        body: "",
      };
      const coloured: BoardIssue = { ...bare, fm: { ...bare.fm, colour: "90" } };

      const promoted = applyDepthColour(bare, 0, FULL_PALETTE, NOW);
      const demoted = applyDepthColour(coloured, 1, FULL_PALETTE, NOW);

      expect(promoted.fm.colour).toBe("15");
      expect(promoted.fm.updated).toBe(NOW);
      expect(demoted.fm.colour).toBeUndefined();
      expect(demoted.fm.updated).toBe(NOW);
      expect(applyDepthColour(coloured, 0, FULL_PALETTE, NOW)).toBe(coloured);
      expect(applyDepthColour(bare, 1, FULL_PALETTE, NOW)).toBe(bare);
    });
  });

  describe("comment mutation equivalence", () => {
    it.effect("matches the skill's comment byte output", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("762b5-comment-target");
        const golden = (yield* goldenAfter("comment", "762b5-comment-target")).toString("utf8");
        const stamp = /- \*\*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\*\*/.exec(golden)?.[1];
        expect(stamp).toBeDefined();
        const next = applyComment(
          parsed,
          { text: "A comment lands here.", by: "tester" },
          stamp!,
          NOW,
        );
        expectBytes(Buffer.from(serializeIssue(next)), Buffer.from(golden, "utf8"));
      }),
    );

    it.effect("appends under an existing Log without a second header", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("762b5-comment-target");
        const first = applyComment(parsed, { text: "first" }, "2026-09-20 12:00", NOW);
        const second = applyComment(first, { text: "second" }, "2026-09-20 12:01", NOW);
        const body = second.body;
        expect(body.match(/^## Log$/gm)?.length).toBe(1);
        expect(body.indexOf("first")).toBeLessThan(body.indexOf("second"));
      }),
    );

    it.effect("creates a Log section when the body has none", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("55041-tag-target");
        const next = applyComment(parsed, { text: "logged" }, "2026-09-20 12:00", NOW);
        expect(next.body).toContain("## Log\n\n- **2026-09-20 12:00** logged\n");
      }),
    );
  });

  describe("tag mutation equivalence", () => {
    it.effect("matches the skill's tag-add byte output", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("55041-tag-target");
        const next = applyTag(parsed, { tag: "beta" }, NOW);
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("tag", "55041-tag-target"),
        );
      }),
    );

    it.effect("matches the skill's tag-remove byte output", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("64eb7-tag-remove-target");
        const next = applyTag(parsed, { tag: "alpha", remove: true }, NOW);
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("tag-remove", "64eb7-tag-remove-target"),
        );
      }),
    );

    it.effect("removes a tag case-insensitively like the skill's -ne comparison", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("64eb7-tag-remove-target");
        const next = applyTag(parsed, { tag: "ALPHA", remove: true }, NOW);
        expect(next.fm.tags).toEqual([]);
      }),
    );

    it.effect("is idempotent when adding an existing tag", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("64eb7-tag-remove-target");
        const next = applyTag(parsed, { tag: "alpha" }, NOW);
        expect(next.fm.tags).toEqual(["alpha"]);
      }),
    );
  });

  describe("link mutation equivalence", () => {
    it.effect("matches the skill's link-add byte output with the canonical target id", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("67e0c-link-target");
        const next = applyLink(
          parsed,
          { type: "blocks", target: "890fa-link-destination" },
          NOW,
          knownIds,
          "890fa-link-destination",
        );
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("link", "67e0c-link-target"),
        );
      }),
    );

    it.effect("matches the skill's link-remove byte output", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("4fbef-link-remove-target");
        const next = applyLink(
          parsed,
          { type: "blocks", target: "4110c-link-remove-destination", remove: true },
          NOW,
          knownIds,
          undefined,
        );
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("link-remove", "4fbef-link-remove-target"),
        );
      }),
    );

    it.effect("stores the canonical target id when the caller typed a short prefix", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("67e0c-link-target");
        const next = applyLink(
          parsed,
          { type: "blocks", target: "0c181" },
          NOW,
          knownIds,
          "890fa-link-destination",
        );
        expect(next.fm.links.blocks).toEqual(["890fa-link-destination"]);
      }),
    );

    it.effect("does not duplicate an edge already stored under a different spelling", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("4fbef-link-remove-target");
        const next = applyLink(
          parsed,
          { type: "blocks", target: "4110c" },
          NOW,
          knownIds,
          "4110c-link-remove-destination",
        );
        expect(next.fm.links.blocks).toEqual(["4110c-link-remove-destination"]);
      }),
    );

    it.effect("rejects a link type outside the vocabulary", () =>
      Effect.gen(function* () {
        const parsed = yield* loadBefore("67e0c-link-target");
        expect(() =>
          applyLink(
            parsed,
            { type: "mentions", target: "890fa-link-destination" },
            NOW,
            knownIds,
            "890fa-link-destination",
          ),
        ).toThrow(BoardRuleError);
      }),
    );
  });

  describe("rollup mutation equivalence", () => {
    it.effect("matches the skill's rollup byte output on the parent", () =>
      Effect.gen(function* () {
        const parent = yield* loadBefore("e594b-rollup-child");
        const child = yield* loadBefore("0fef4-rollup-grandchild");
        const next = applyRollup(
          parent,
          { id: child.fm.id, title: child.fm.title },
          { status: "done", text: "Resolved cleanly" },
          NOW,
        );
        expectBytes(
          Buffer.from(serializeIssue(next)),
          yield* goldenAfter("rollup", "e594b-rollup-child"),
        );
      }),
    );

    it.effect("replaces an existing child resolution line instead of appending a second one", () =>
      Effect.gen(function* () {
        const parent = yield* loadBefore("e594b-rollup-child");
        const first = applyRollup(
          parent,
          { id: "0fef4-rollup-grandchild", title: "Rollup grandchild" },
          { status: "done", text: "first" },
          NOW,
        );
        const second = applyRollup(
          first,
          { id: "0fef4-rollup-grandchild", title: "Rollup grandchild" },
          { status: "cancelled", text: "second" },
          NOW,
        );
        expect(second.body.match(/^- child 0fef4-rollup-grandchild/gm)?.length).toBe(1);
        expect(second.body).toContain("cancelled: second");
      }),
    );

    it.effect("inserts a Child resolutions section before an existing Log", () =>
      Effect.gen(function* () {
        const commented = applyComment(
          yield* loadBefore("762b5-comment-target"),
          { text: "context" },
          "2026-09-20 12:00",
          NOW,
        );
        const next = applyRollup(
          commented,
          { id: "0fef4-rollup-grandchild", title: "Rollup grandchild" },
          { status: "done", text: "text" },
          NOW,
        );
        expect(next.body.indexOf("## Child resolutions")).toBeGreaterThan(-1);
        expect(next.body.indexOf("## Child resolutions")).toBeLessThan(next.body.indexOf("## Log"));
      }),
    );
  });
});
