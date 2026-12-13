import { authClient } from "@/lib/auth-client";
import { getApiBaseUrl } from "@/lib/helpers";
import { InfiniteData, useInfiniteQuery } from "@tanstack/react-query";

import type {
  HiddenCommentsPageParams,
  HiddenCommentsResponse,
} from "@/types/index";

// ─────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────

const HIDDEN_COMMENTS_PAGE_SIZE = 10;

const FETCH_HIDDEN_COMMENTS_TIMEOUT_MS = 15000;

// ─────────────────────────────────────────────
// ACCOUNT-SPECIFIC QUERY KEY
// ─────────────────────────────────────────────

export const getHiddenCommentsQueryKey = (userId: string) =>
  ["hiddenComments", userId] as const;

// ─────────────────────────────────────────────
// FETCH HIDDEN COMMENTS
// ─────────────────────────────────────────────

export const useUnhideCommentsInfiniteScroll = () => {
  // ───────────────────────────────────────────
  // AUTHENTICATED USER
  // ───────────────────────────────────────────

  const { data: session, isPending: isSessionPending } =
    authClient.useSession();

  const userId = session?.user?.id;

  // ───────────────────────────────────────────
  // FETCH HIDDEN COMMENTS
  // GET /api/v1/comments-visibility/fetch
  // ───────────────────────────────────────────

  const fetchHiddenComments = async ({
    cursor,
  }: HiddenCommentsPageParams): Promise<HiddenCommentsResponse> => {
    const cookies = await authClient.getCookie();

    if (!cookies) {
      throw new Error("Your session has expired. Please sign in again.");
    }

    const baseUrl = getApiBaseUrl();

    const controller = new AbortController();

    let timedOut = false;

    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_HIDDEN_COMMENTS_TIMEOUT_MS);

    try {
      const params = new URLSearchParams({
        limit: String(HIDDEN_COMMENTS_PAGE_SIZE),
      });

      if (cursor !== null) {
        params.set("cursor", cursor);
      }

      const response = await fetch(
        `${baseUrl}/api/v1/comments-visibility/fetch?${params.toString()}`,
        {
          method: "GET",
          headers: {
            Cookie: cookies,
            Accept: "application/json",
          },
          credentials: "omit",
          signal: controller.signal,
        },
      );

      let responseData: HiddenCommentsResponse | null = null;

      try {
        responseData = (await response.json()) as HiddenCommentsResponse;
      } catch (error) {
        if (timedOut) {
          throw error;
        }

        throw new Error("The server returned an invalid response.");
      }

      if (!response.ok) {
        throw new Error(
          (responseData as unknown as { error?: string })?.error ||
            `Unable to fetch hidden comments. Server returned ${response.status}.`,
        );
      }

      if (
        !responseData ||
        !Array.isArray(responseData.data) ||
        !responseData.pagination
      ) {
        throw new Error("Invalid hidden comments response.");
      }

      return responseData;
    } catch (error) {
      if (timedOut) {
        throw new Error(
          "The request timed out. Please check your internet connection and try again.",
        );
      }

      if (error instanceof Error) {
        throw error;
      }

      throw new Error("Something went wrong while fetching hidden comments.");
    } finally {
      clearTimeout(timeoutId);
    }
  };

  // ───────────────────────────────────────────
  // INFINITE QUERY
  // ───────────────────────────────────────────

  const query = useInfiniteQuery<
    HiddenCommentsResponse,
    Error,
    InfiniteData<HiddenCommentsResponse>,
    readonly ["hiddenComments", string],
    string | null
  >({
    // Each authenticated account gets its own cache.
    queryKey: getHiddenCommentsQueryKey(userId ?? ""),

    // Do not fetch until the authentication session
    // has finished loading and a user is authenticated.
    enabled: !isSessionPending && Boolean(userId),

    queryFn: ({ pageParam }) =>
      fetchHiddenComments({
        cursor: pageParam,
      }),

    initialPageParam: null,

    getNextPageParam: (lastPage) => {
      if (lastPage.pagination.hasNextPage && lastPage.pagination.nextCursor) {
        return lastPage.pagination.nextCursor;
      }

      return undefined;
    },

    staleTime: 30 * 1000,

    gcTime: 5 * 60 * 1000,

    refetchOnWindowFocus: false,

    retry: 2,

    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
  });

  return query;
};
