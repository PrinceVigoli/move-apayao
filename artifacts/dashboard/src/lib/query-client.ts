import { QueryClient } from "@tanstack/react-query"

/**
 * Keeps what the pages have read. Everything is asked and sent also while the
 * browser thinks that there is no internet: a page then says that it can't be
 * loaded, and a change fails at once. The other way a page shows nothing at
 * all, and a deletion could be carried out hours later, when nobody thinks of
 * it any more.
 *
 * How often a question is asked again depends on the failure. When the server
 * starts again, the web server in front of it answers at once, and after a few
 * seconds all is well. On a line without answers each try takes half a minute:
 * once more is enough, then the page says so. It comes back by itself
 * (lib/server-watch.ts).
 */
export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: "always",
        refetchOnReconnect: true,
        retry: (failures, error) => failures < (typeof (error as { status?: unknown }).status === "number" ? 3 : 1),
      },
      mutations: { networkMode: "always" },
    },
  })
}
