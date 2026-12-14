import { useEffect, useRef } from "react";
import { tvApi } from "./lunaClient";

export function useSessionActivity(enabled: boolean, check: (proxyPort: number) => void) {
  const callback = useRef(check);
  callback.current = check;
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const renew = () => {
      if (document.hidden) return;
      void tvApi.setSessionActivity(true).then(port => {
        if (!disposed) callback.current(port);
      }).catch(() => console.warn("[webOS] ACTIVITY_UNAVAILABLE"));
    };
    renew();
    const interval = window.setInterval(renew, 20000);
    document.addEventListener("visibilitychange", renew);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", renew);
      void tvApi.setSessionActivity(false).catch(() => {});
    };
  }, [enabled]);
}
