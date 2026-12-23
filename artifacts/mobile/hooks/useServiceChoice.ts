import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { parseServiceChoice, type ServiceChoice } from "@/lib/service-choice";

const STORAGE_KEY = "moveapayao.serviceChoice";

// Module-level store so every mounted screen sees the same choice. `null`
// until the passenger picks a service or one is read from storage.
let current: ServiceChoice | null = null;
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<(s: ServiceChoice | null) => void>();

function publish(next: ServiceChoice) {
  current = next;
  listeners.forEach((l) => l(next));
}

function loadOnce(): Promise<void> {
  if (loaded) return Promise.resolve();
  loading ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((stored) => {
      // A choice made before the stored value arrived wins. Old builds
      // stored "trike"; it is read as "ctrike" and not written back.
      const parsed = parseServiceChoice(stored);
      if (!loaded && parsed !== null) {
        publish(parsed);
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
  service: ServiceChoice | null;
  setService: (s: ServiceChoice) => void;
} {
  const [service, setLocal] = useState<ServiceChoice | null>(current);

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
