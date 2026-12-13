import { authClient } from "@/lib/auth-client";
import { getApiBaseUrl } from "@/lib/helpers";
import {
  useMutation,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";

import { Alert } from "react-native";

import type {
  HiddenCommentsResponse,
  UnhideCommentResponse,
} from "@/types/index";

// ─────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────

const UNHIDE_COMMENT_TIMEOUT_MS = 15000;

export const useUnhideCommentsMutation = () => {
  const queryClient = useQueryClient();

  // ─────────────────────────────────────────────
  // UNHIDE COMMENT
  // DELETE /api/v1/comments-visibility/:commentId/hide
  // ─────────────────────────────────────────────

  const unhideComment = async (
    commentId: string,
  ): Promise<UnhideCommentResponse> => {
    if (!commentId) {
      throw new Error("Invalid comment ID.");
    }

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
    }, UNHIDE_COMMENT_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${baseUrl}/api/v1/comments-visibility/${encodeURIComponent(commentId)}/hide`,
        {
          method: "DELETE",
          headers: {
            Cookie: cookies,
            Accept: "application/json",
          },
          credentials: "omit",
          signal: controller.signal,
        },
      );

      let responseData: UnhideCommentResponse | null = null;

      try {
        responseData = (await response.json()) as UnhideCommentResponse;
      } catch (error) {
        if (timedOut) {
          throw error;
        }

        responseData = null;
      }

      if (!response.ok) {
        throw new Error(
          responseData?.message ||
            responseData?.error ||
            `Unable to unhide comment. Server returned ${response.status}.`,
        );
      }

      return (
        responseData ?? {
          commentId,
          hidden: false,
        }
      );
    } catch (error) {
      if (timedOut) {
        throw new Error(
          "The unhide request timed out. The server may still have processed it. Please refresh your hidden comments before trying again.",
        );
      }

      if (error instanceof Error) {
        throw error;
      }

      throw new Error("Something went wrong while unhiding this comment.");
    } finally {
      clearTimeout(timeoutId);
    }
  };

  // ───────────────────────────────────────────
  // INVALIDATE COMMENT CACHES
  // ───────────────────────────────────────────

  const invalidateCommentCaches = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["comments"],
      }),

      queryClient.invalidateQueries({
        queryKey: ["replies"],
      }),

      queryClient.invalidateQueries({
        queryKey: ["hiddenComments"],
      }),
    ]);
  };

  // ───────────────────────────────────────────
  // UNHIDE MUTATION
  // ───────────────────────────────────────────

  const unhideMutation = useMutation<UnhideCommentResponse, Error, string>({
    mutationFn: unhideComment,

    onSuccess: async (_response, commentId) => {
      // Immediately remove the successfully unhidden
      // comment from all account-scoped hidden-comments caches.

      queryClient.setQueriesData<
        InfiniteData<HiddenCommentsResponse, string | null>
      >(
        {
          queryKey: ["hiddenComments"],
        },
        (oldData) => {
          if (!oldData) {
            return oldData;
          }

          return {
            ...oldData,

            pages: oldData.pages.map((page) => ({
              ...page,

              data: page.data.filter(
                (comment) => comment.commentId !== commentId,
              ),
            })),
          };
        },
      );

      // Refresh comments, replies and hidden comments.
      await invalidateCommentCaches();
    },

    onError: (error) => {
      Alert.alert("Unable to unhide comment", error.message, [
        {
          text: "OK",
          style: "default",
        },
      ]);
    },
  });

  return {
    unhideMutation,
  };
};
