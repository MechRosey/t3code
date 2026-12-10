import { useSyncExternalStore } from "react";

import { shouldUseRightPanelSheetLayout } from "../rightPanelLayout";
import { isElectron } from "~/env";

// Element fullscreen grows the viewport to the screen. Switching layout then would remount
// the panel, and removing the fullscreen element (e.g. a video) makes the browser exit fullscreen.
let sheetLayoutBeforeFullscreen = false;

function subscribe(callback: () => void): () => void {
  window.addEventListener("resize", callback);
  document.addEventListener("fullscreenchange", callback);
  if (!isElectron) {
    return () => {
      window.removeEventListener("resize", callback);
      document.removeEventListener("fullscreenchange", callback);
    };
  }
  let resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const onResolutionChange = () => {
    resolution.removeEventListener("change", onResolutionChange);
    resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    resolution.addEventListener("change", onResolutionChange);
    callback();
  };
  resolution.addEventListener("change", onResolutionChange);
  return () => {
    window.removeEventListener("resize", callback);
    document.removeEventListener("fullscreenchange", callback);
    resolution.removeEventListener("change", onResolutionChange);
  };
}

function getSnapshot(): boolean {
  if (document.fullscreenElement) return sheetLayoutBeforeFullscreen;
  sheetLayoutBeforeFullscreen = shouldUseRightPanelSheetLayout(
    { viewportWidth: window.innerWidth, devicePixelRatio: window.devicePixelRatio },
    isElectron,
  );
  return sheetLayoutBeforeFullscreen;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useRightPanelSheetLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
