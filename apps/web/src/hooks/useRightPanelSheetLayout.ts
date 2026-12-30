import { useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { useOwnerWindow } from "../lib/ownerWindow";
import { shouldUseRightPanelSheetLayout } from "../rightPanelLayout";

// Element fullscreen grows the viewport to the screen. Switching layout then would remount
// the panel, and removing the fullscreen element (e.g. a video) makes the browser exit fullscreen.
// Kept per window, so a thread pop-out follows its own size.
const sheetLayoutBeforeFullscreen = new WeakMap<Window, boolean>();

export function readRightPanelSheetLayout(view: Window) {
  if (view.document.fullscreenElement) return sheetLayoutBeforeFullscreen.get(view) ?? false;
  const sheetLayout = shouldUseRightPanelSheetLayout(
    { viewportWidth: view.innerWidth, devicePixelRatio: view.devicePixelRatio },
    isElectron,
  );
  sheetLayoutBeforeFullscreen.set(view, sheetLayout);
  return sheetLayout;
}

function subscribeToWindow(view: Window, callback: () => void): () => void {
  view.addEventListener("resize", callback);
  view.document.addEventListener("fullscreenchange", callback);
  if (!isElectron) {
    return () => {
      view.removeEventListener("resize", callback);
      view.document.removeEventListener("fullscreenchange", callback);
    };
  }
  let resolution = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
  const onResolutionChange = () => {
    resolution.removeEventListener("change", onResolutionChange);
    resolution = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
    resolution.addEventListener("change", onResolutionChange);
    callback();
  };
  resolution.addEventListener("change", onResolutionChange);
  return () => {
    view.removeEventListener("resize", callback);
    view.document.removeEventListener("fullscreenchange", callback);
    resolution.removeEventListener("change", onResolutionChange);
  };
}

function getServerSnapshot() {
  return false;
}

export function useRightPanelSheetLayout(): boolean {
  const view = useOwnerWindow();
  return useSyncExternalStore(
    (callback) => subscribeToWindow(view, callback),
    () => readRightPanelSheetLayout(view),
    getServerSnapshot,
  );
}
