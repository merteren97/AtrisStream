export function diagnostic(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.match(/^(BRIDGE_UNAVAILABLE|STORAGE_UNAVAILABLE|LUNA_TIMEOUT|LAN_UNAVAILABLE|REPO_[A-Z0-9_]+)\b/)?.[1]
    || (message.includes("PalmServiceBridge") ? "BRIDGE_UNAVAILABLE" : "LUNA_UNAVAILABLE");
}
