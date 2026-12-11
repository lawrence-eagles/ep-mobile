import { authClient } from "@/lib/auth-client";
import { getEnv } from "@/lib/env";
import { commentFeedResponse } from "@/types";
import {
  InfiniteData,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

// ================= TYPES =================

type CommentsInfiniteData = InfiniteData<commentFeedResponse>;

interface PreviousLikeState {
  isLiked: boolean;
  likesCount: number;
}

interface MutationContext {
  previousLikeState?: PreviousLikeState;
}

// ================= HELPERS =================

const updateCommentLikeState = (
  data: CommentsInfiniteData,
  commentId: string,
  isLiked: boolean,
): CommentsInfiniteData => {
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      comments: page.comments.map((comment) => {
        // Top-level comment
        if (comment.id === commentId) {
          return {
            ...comment,
            isLiked,
            likesCount: isLiked
              ? comment.likesCount + 1
              : Math.max(0, comment.likesCount - 1),
          };
        }

        // Replies
        return {
          ...comment,
          replies:
            comment.replies?.map((reply) =>
              reply.id === commentId
                ? {
                    ...reply,
                    isLiked,
                    likesCount: isLiked
                      ? reply.likesCount + 1
                      : Math.max(0, reply.likesCount - 1),
                  }
                : reply,
            ) ?? [],
        };
      }),
    })),
  };
};

/**
 * Gets the current like state for the target comment.
 * Returns undefined if the comment is not currently in the cache.
 */
const getCommentLikeState = (
  data: CommentsInfiniteData,
  commentId: string,
): PreviousLikeState | undefined => {
  for (const page of data.pages) {
    for (const comment of page.comments) {
      if (comment.id === commentId) {
        return {
          isLiked: comment.isLiked,
          likesCount: comment.likesCount,
        };
      }

      const reply = comment.replies?.find((item) => item.id === commentId);

      if (reply) {
        return {
          isLiked: reply.isLiked,
          likesCount: reply.likesCount,
        };
      }
    }
  }

  return undefined;
};

/**
 * Rolls back only the target comment's like fields.
 *
 * It deliberately works against the current cache rather than restoring
 * an earlier feed snapshot. If a concurrent hide has removed the comment,
 * this helper leaves it removed.
 */
const restoreCommentLikeState = (
  data: CommentsInfiniteData,
  commentId: string,
  previousLikeState: PreviousLikeState,
): CommentsInfiniteData => {
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      comments: page.comments.map((comment) => {
        // Top-level comment
        if (comment.id === commentId) {
          return {
            ...comment,
            isLiked: previousLikeState.isLiked,
            likesCount: previousLikeState.likesCount,
          };
        }

        // Replies
        return {
          ...comment,
          replies:
            comment.replies?.map((reply) =>
              reply.id === commentId
                ? {
                    ...reply,
                    isLiked: previousLikeState.isLiked,
                    likesCount: previousLikeState.likesCount,
                  }
                : reply,
            ) ?? [],
        };
      }),
    })),
  };
};

// ================= HOOK =================

export const useCommentsMutations = (postId: string) => {
  const queryClient = useQueryClient();
  const env = getEnv();
  const API_BASE_URL = env.BACKEND_URL;

  const queryKey = ["comments", postId];

  // ================= LIKE =================

  const likeMutation = useMutation<void, Error, string, MutationContext>({
    mutationFn: async (commentId) => {
      const cookies = await authClient.getCookie();

      const res = await fetch(`${API_BASE_URL}/api/v1/comment-likes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cookies ? { Cookie: cookies } : {}),
        },
        credentials: "omit",
        body: JSON.stringify({ commentId }),
      });

      if (!res.ok) {
        throw new Error("Failed to like comment");
      }
    },

    onMutate: async (commentId) => {
      await queryClient.cancelQueries({ queryKey });

      const currentData =
        queryClient.getQueryData<CommentsInfiniteData>(queryKey);

      const previousLikeState = currentData
        ? getCommentLikeState(currentData, commentId)
        : undefined;

      if (currentData) {
        queryClient.setQueryData<CommentsInfiniteData>(queryKey, (old) =>
          old ? updateCommentLikeState(old, commentId, true) : old,
        );
      }

      return { previousLikeState };
    },

    onError: (_error, commentId, context) => {
      if (!context?.previousLikeState) {
        return;
      }

      queryClient.setQueryData<CommentsInfiniteData>(
        queryKey,
        (currentData) => {
          if (!currentData) {
            return currentData;
          }

          return restoreCommentLikeState(
            currentData,
            commentId,
            context.previousLikeState!,
          );
        },
      );
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
  });

  // ================= UNLIKE =================

  const unlikeMutation = useMutation<void, Error, string, MutationContext>({
    mutationFn: async (commentId) => {
      const cookies = await authClient.getCookie();

      const res = await fetch(
        `${API_BASE_URL}/api/v1/comment-likes/${encodeURIComponent(commentId)}`,
        {
          method: "DELETE",
          headers: {
            ...(cookies ? { Cookie: cookies } : {}),
          },
          credentials: "omit",
        },
      );

      if (!res.ok) {
        throw new Error("Failed to unlike comment");
      }
    },

    onMutate: async (commentId) => {
      await queryClient.cancelQueries({ queryKey });

      const currentData =
        queryClient.getQueryData<CommentsInfiniteData>(queryKey);

      const previousLikeState = currentData
        ? getCommentLikeState(currentData, commentId)
        : undefined;

      if (currentData) {
        queryClient.setQueryData<CommentsInfiniteData>(queryKey, (old) =>
          old ? updateCommentLikeState(old, commentId, false) : old,
        );
      }

      return { previousLikeState };
    },

    onError: (_error, commentId, context) => {
      if (!context?.previousLikeState) {
        return;
      }

      queryClient.setQueryData<CommentsInfiniteData>(
        queryKey,
        (currentData) => {
          if (!currentData) {
            return currentData;
          }

          return restoreCommentLikeState(
            currentData,
            commentId,
            context.previousLikeState!,
          );
        },
      );
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
  });

  return {
    likeMutation,
    unlikeMutation,
  };
};
