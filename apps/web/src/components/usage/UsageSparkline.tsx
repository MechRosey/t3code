import type { LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  CHUNK_MINUTES,
  SPARKLINE_HEIGHT_PX,
  limitHistoryVersion,
  poolSparkline,
  recordedSamples,
  subscribeLimitHistory,
} from "./usageLimitHistory";

const SPARKLINE_STROKE_WIDTH = 1.5;

export function UsageSparkline({
  pool,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  useSyncExternalStore(subscribeLimitHistory, limitHistoryVersion);
  const sparkline = poolSparkline(pool, recordedSamples, now);
  if (sparkline === null) return null;
  return (
    <svg
      role="img"
      aria-label={gt`Quota used per ${{ minutes: CHUNK_MINUTES }} minutes`}
      viewBox={`0 0 ${sparkline.chunkCount} ${SPARKLINE_HEIGHT_PX}`}
      preserveAspectRatio="none"
      className="mt-2 w-full overflow-visible"
      style={{ height: SPARKLINE_HEIGHT_PX }}
    >
      <polyline
        points={sparkline.points.map((point) => `${point.x},${point.y}`).join(" ")}
        fill="none"
        stroke={color}
        strokeWidth={SPARKLINE_STROKE_WIDTH}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
