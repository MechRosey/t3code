import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";

Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
const { useRightPanelSheetLayout } = await import("./useRightPanelSheetLayout");

const INLINE_WIDTH = 1280;
const SHEET_WIDTH = 900;

function Probe() {
  return <output>{String(useRightPanelSheetLayout())}</output>;
}

const usesSheet = (container: HTMLElement) =>
  container.querySelector("output")!.textContent === "true";

function stubViewport() {
  const viewport = { innerWidth: INLINE_WIDTH, devicePixelRatio: 1 };
  const width = vi.spyOn(window, "innerWidth", "get").mockImplementation(() => viewport.innerWidth);
  const ratio = vi
    .spyOn(window, "devicePixelRatio", "get")
    .mockImplementation(() => viewport.devicePixelRatio);
  return Object.assign(viewport, {
    [Symbol.dispose]() {
      ratio.mockRestore();
      width.mockRestore();
    },
  });
}

async function resizeTo(viewport: { innerWidth: number }, width: number) {
  await act(() => {
    viewport.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

it("flips between inline and sheet host as the window resizes across the breakpoint", async () => {
  using viewport = stubViewport();
  await using screen = await render(<Probe />);
  expect(usesSheet(screen.container)).toBe(false);

  await resizeTo(viewport, SHEET_WIDTH);
  expect(usesSheet(screen.container)).toBe(true);

  await resizeTo(viewport, INLINE_WIDTH);
  expect(usesSheet(screen.container)).toBe(false);
});

it("re-arms the resolution query and flips the host when devicePixelRatio changes without a resize", async () => {
  using viewport = stubViewport();
  viewport.innerWidth = SHEET_WIDTH;
  const queries: string[] = [];
  const armed: EventTarget[] = [];
  using _matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    queries.push(query);
    const media = Object.assign(new EventTarget(), { matches: false }) as MediaQueryList;
    armed.push(media);
    return media;
  });

  await using screen = await render(<Probe />);
  expect(usesSheet(screen.container)).toBe(true);
  expect(queries).toEqual(["(resolution: 1dppx)"]);

  await act(() => {
    viewport.devicePixelRatio = 2;
    armed.forEach((media) => media.dispatchEvent(new Event("change")));
  });
  expect(usesSheet(screen.container)).toBe(false);
  expect(queries).toEqual(["(resolution: 1dppx)", "(resolution: 2dppx)"]);
});

function Layout() {
  return <output>{useRightPanelSheetLayout() ? "sheet" : "inline"}</output>;
}

it("keeps the sheet layout while an element is fullscreen and the viewport grows", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(900, 700);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  let fullscreenElement: Element | null = null;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => fullscreenElement,
  });
  using _fullscreen = {
    [Symbol.dispose]: () => {
      Reflect.deleteProperty(document, "fullscreenElement");
    },
  };
  await using screen = await render(<Layout />);
  const output = screen.getByRole("status");
  await expect.element(output).toHaveTextContent("sheet");

  await act(() => {
    fullscreenElement = document.body;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  const query = window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const queryChanged = new Promise((resolve) =>
    query.addEventListener("change", resolve, { once: true }),
  );
  await page.viewport(1400, 900);
  await act(() => queryChanged);
  expect(output.element().textContent).toBe("sheet");

  await act(() => {
    fullscreenElement = null;
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  await expect.element(output).toHaveTextContent("inline");
});
