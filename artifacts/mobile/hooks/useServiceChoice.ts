import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

export type ServiceChoice = "ejeep" | "trike";

const STORAGE_KEY = "moveapayao.serviceChoice";

// Module-level store so Home and the Book tab (both mounted at once in the tab
// navigator) always see the same choice.
let current: ServiceChoice = "ejeep";
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<(s: ServiceChoice) => void>();

function publish(next: ServiceChoice) {
  current = next;
  listeners.forEach((l) => l(next));
}

function loadOnce(): Promise<void> {
  if (loaded) return Promise.resolve();
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((stored) => {
      // A choice made before the stored value arrived wins.
      if (!loaded && (stored === "ejeep" || stored === "trike")) {
        publish(stored);
      }
    })
    .catch(() => {
      /* keep the default */
    })
    .finally(() => {
      loaded = true;
    });
  return loading;
}

export function useServiceChoice(): {
  service: ServiceChoice;
  setService: (s: ServiceChoice) => void;
} {
  const [service, setLocal] = useState<ServiceChoice>(current);

  useEffect(() => {
    listeners.add(setLocal);
    setLocal(current);
    void loadOnce();
    return () => {
      listeners.delete(setLocal);
    };
  }, []);

  const setService = useCallback((next: ServiceChoice) => {
    loaded = true;
    publish(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {
      /* choice still holds for this session */
    });
  }, []);

  return { service, setService };
}
