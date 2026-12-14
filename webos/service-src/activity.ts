export interface Manager {
  create(name: string, callback: (activity: object) => void): void;
  complete(activity: object, callback: () => void): void;
}

// The UI renews only during playback or interactive pairing. A killed UI
// cannot leave the JS service running indefinitely.
export function sessionActivity(manager?: Manager) {
  let timer: NodeJS.Timeout | undefined;
  let active: object | undefined;
  let pending = false;
  function release() {
    clearTimeout(timer);
    timer = undefined;
    if (active && manager) {
      const previous = active;
      active = undefined;
      try { manager.complete(previous, () => {}); }
      catch { console.warn("[webOS] ACTIVITY_COMPLETE_FAILED"); }
    }
  }
  return (enabled: boolean) => {
    if (!enabled) return release();
    if (!manager) return;
    clearTimeout(timer);
    timer = setTimeout(release, 45000);
    if (active || pending) return;
    pending = true;
    try {
      manager.create("atrisStreamSession", activity => {
        pending = false;
        active = activity;
        if (!timer) release();
      });
    } catch {
      pending = false;
      console.warn("[webOS] ACTIVITY_CREATE_FAILED");
    }
  };
}
