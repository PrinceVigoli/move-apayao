import { useEffect, useState } from "react";
import { isPublicServiceMap, type PublicServiceMap } from "./service-map";

const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

// One request per page load: the coverage section and the hero phone share it.
let serviceMapPromise: Promise<PublicServiceMap> | null = null;

async function loadServiceMap(): Promise<PublicServiceMap> {
  const response = await fetch(`${API_BASE}/api/public/service-map`);
  if (!response.ok) throw new Error("Service map unavailable");
  const body: unknown = await response.json().catch(() => null);
  if (!isPublicServiceMap(body)) throw new Error("Service map unavailable");
  return body;
}

export function useServiceMap(): {
  data: PublicServiceMap | null;
  isLoading: boolean;
  error: Error | null;
} {
  const [data, setData] = useState<PublicServiceMap | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    serviceMapPromise ??= loadServiceMap();
    serviceMapPromise
      .then((map) => {
        if (!cancelled) setData(map);
      })
      .catch((reason: unknown) => {
        if (!cancelled)
          setError(
            reason instanceof Error
              ? reason
              : new Error("Service map unavailable"),
          );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { data, isLoading, error };
}
