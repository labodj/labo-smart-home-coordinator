/**
 * A bridge ping proves reachability of the bridge only. An invalidated
 * snapshot bypasses the normal recovery backoff once, while later pings
 * only request missing data and respect an outstanding request.
 */
export const bridgeRecovery = (
  connected: boolean,
  synchronized: boolean,
  invalidated: boolean,
): "cancel" | "refresh" | "missing" => {
  if (!connected) return "cancel";
  return !synchronized && invalidated ? "refresh" : "missing";
};
