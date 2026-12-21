import * as Cause from "effect/Cause";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const ENVIRONMENT_REQUEST_FAILED = msg("The environment request failed.");

export function boardFailureMessage(
  cause: Cause.Cause<unknown>,
  resolve: MessageResolver = mSource,
): string {
  try {
    const error = Cause.squash(cause);
    if (error instanceof Error && error.message.trim().length > 0) {
      return error.message;
    }
  } catch {
    return resolve(ENVIRONMENT_REQUEST_FAILED);
  }
  return resolve(ENVIRONMENT_REQUEST_FAILED);
}
