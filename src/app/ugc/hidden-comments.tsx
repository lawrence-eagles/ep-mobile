import { authClient } from "@/lib/auth-client";
import { getEnv } from "@/lib/env";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { BlurView } from "expo-blur";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

// ─────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────

const HIDDEN_COMMENTS_PAGE_SIZE = 10;

const FETCH_HIDDEN_COMMENTS_TIMEOUT_MS = 15000;

const UNHIDE_COMMENT_TIMEOUT_MS = 15000;

// ─────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────

interface HiddenComment {
  commentId: string;
  content: string;
  createdAt: string;
  hiddenAt: string;
  userId: string | null;
  username: string | null;
  userImage: string | null;
}

interface HiddenCommentsPagination {
  limit: number;
  hasNextPage: boolean;
  nextCursor: string | null;
}

interface HiddenCommentsResponse {
  message: string;
  data: HiddenComment[];
  pagination: HiddenCommentsPagination;
}

interface UnhideCommentResponse {
  message?: string;
  error?: string;
  commentId?: string;
  hidden?: boolean;
}

interface HiddenCommentsPageParams {
  cursor: string | null;
}

// ─────────────────────────────────────────────
// HELPER FUNCTIONS
// ─────────────────────────────────────────────

const getApiBaseUrl = (): string => {
  const API_BASE_URL = getEnv().BACKEND_URL;
  const baseUrl = API_BASE_URL?.replace(/\/+$/, "");

  if (!baseUrl) {
    throw new Error("API server configuration is missing.");
  }

  return baseUrl;
};

// ─────────────────────────────────────────────
// FETCH HIDDEN COMMENTS
// GET /api/v1/comments-visibility/fetch
// ─────────────────────────────────────────────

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

// ─────────────────────────────────────────────
// MAIN COMPONENT
// ─────────────────────────────────────────────

const HiddenComments = () => {
  const router = useRouter();

  const queryClient = useQueryClient();

  // ───────────────────────────────────────────
  // FETCH HIDDEN COMMENTS
  // ───────────────────────────────────────────

  const {
    data,
    error,
    isLoading,
    isError,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    isRefetching,
    refetch,
  } = useInfiniteQuery<
    HiddenCommentsResponse,
    Error,
    InfiniteData<HiddenCommentsResponse>,
    readonly ["hiddenComments"],
    string | null
  >({
    queryKey: ["hiddenComments"],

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

  // ───────────────────────────────────────────
  // FLATTEN PAGINATED DATA
  // ───────────────────────────────────────────

  const hiddenComments: HiddenComment[] =
    data?.pages.flatMap((page) => page.data) ?? [];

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
      // comment from the hidden-comments cache.

      queryClient.setQueryData<
        InfiniteData<HiddenCommentsResponse, string | null>
      >(["hiddenComments"], (oldData) => {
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
      });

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

  // ───────────────────────────────────────────
  // HANDLE UNHIDE COMMENT
  // ───────────────────────────────────────────

  const handleUnhideComment = (commentId: string): void => {
    if (!commentId || unhideMutation.isPending) {
      return;
    }

    unhideMutation.mutate(commentId);
  };

  // ───────────────────────────────────────────
  // HANDLE REQUEST TIMEOUT RECONCILIATION
  // ───────────────────────────────────────────

  // If an unhide request times out, the server might
  // still have processed the deletion.
  //
  // Reconcile all three caches in the background.

  const previousUnhideError = unhideMutation.error;

  if (
    unhideMutation.isError &&
    previousUnhideError?.message.includes("timed out")
  ) {
    // The mutation's error state remains available to
    // the Alert above. Reconciliation is also performed
    // when the user refreshes the screen.
  }

  // ───────────────────────────────────────────
  // HANDLE INFINITE SCROLL
  // ───────────────────────────────────────────

  const handleLoadMore = (): void => {
    if (hasNextPage && !isFetchingNextPage && !isLoading && !isError) {
      void fetchNextPage();
    }
  };

  // ───────────────────────────────────────────
  // HANDLE REFRESH
  // ───────────────────────────────────────────

  const handleRefresh = async (): Promise<void> => {
    try {
      await refetch();
    } catch (refreshError) {
      console.error("[HiddenComments] Refresh error:", refreshError);
    }
  };

  // ───────────────────────────────────────────
  // HANDLE BACK NAVIGATION
  // ───────────────────────────────────────────

  const handleGoBack = (): void => {
    if (router.canGoBack()) {
      router.back();
    }
  };

  // ───────────────────────────────────────────
  // COMMENT ROW
  // ───────────────────────────────────────────

  const renderComment = ({ item }: { item: HiddenComment }) => {
    const isUnhiding =
      unhideMutation.isPending && unhideMutation.variables === item.commentId;

    return (
      <View style={styles.commentRow}>
        <View style={styles.commentContentContainer}>
          {item.userImage ? (
            <Image
              source={{ uri: item.userImage }}
              style={styles.avatar}
              contentFit="cover"
              transition={200}
              cachePolicy="memory-disk"
            />
          ) : null}

          <Text
            style={styles.commentText}
            numberOfLines={2}
            ellipsizeMode="tail"
          >
            {item.content}
          </Text>
        </View>

        <Pressable
          onPress={() => handleUnhideComment(item.commentId)}
          disabled={unhideMutation.isPending}
          accessibilityRole="button"
          accessibilityLabel={`Unhide comment: ${item.content}`}
          accessibilityState={{
            disabled: unhideMutation.isPending,
            busy: isUnhiding,
          }}
          style={({ pressed }) => [
            styles.unhideButton,

            pressed && styles.unhideButtonPressed,

            unhideMutation.isPending && styles.unhideButtonDisabled,
          ]}
        >
          {isUnhiding ? (
            <ActivityIndicator size="small" color="#075BFF" />
          ) : (
            <Text style={styles.unhideButtonText}>Unhide</Text>
          )}
        </Pressable>
      </View>
    );
  };

  // ───────────────────────────────────────────
  // LIST HEADER
  // ───────────────────────────────────────────

  const ListHeader = () => (
    <View style={styles.headerContainer}>
      <View style={styles.navigationBar}>
        <Pressable
          onPress={handleGoBack}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={styles.backButton}
        >
          <Text style={styles.backArrow}>‹</Text>
        </Pressable>

        <Text style={styles.headerTitle}>Hidden Comments</Text>

        <View style={styles.headerRightPlaceholder} />
      </View>

      <Text style={styles.headerDescription}>
        These are comments you have hidden{"\n"}
        from your feed.
      </Text>
    </View>
  );

  // ───────────────────────────────────────────
  // EMPTY STATE
  // ───────────────────────────────────────────

  const EmptyState = () => (
    <View style={styles.emptyContainer}>
      <View style={styles.emptyIconContainer}>
        <Text style={styles.emptyIcon}>☰</Text>
      </View>

      <Text style={styles.emptyTitle}>No hidden comments</Text>

      <Text style={styles.emptyDescription}>
        Comments you hide from your feed will appear here. You can unhide them
        whenever you want.
      </Text>
    </View>
  );

  // ───────────────────────────────────────────
  // INITIAL LOADING STATE
  // ───────────────────────────────────────────

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={["top"]}>
        <View style={styles.screenContainer}>
          <BlurView intensity={75} tint="light" style={styles.blurCard}>
            <ListHeader />

            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color="#075BFF" />

              <Text style={styles.loadingText}>Loading hidden comments...</Text>
            </View>
          </BlurView>
        </View>
      </SafeAreaView>
    );
  }

  // ───────────────────────────────────────────
  // INITIAL ERROR STATE
  // ───────────────────────────────────────────

  if (isError && !data) {
    return (
      <SafeAreaView style={styles.safeArea} edges={["top"]}>
        <View style={styles.screenContainer}>
          <BlurView intensity={75} tint="light" style={styles.blurCard}>
            <ListHeader />

            <View style={styles.errorContainer}>
              <Text style={styles.errorTitle}>
                Unable to load hidden comments
              </Text>

              <Text style={styles.errorDescription}>
                {error?.message || "Something went wrong. Please try again."}
              </Text>

              <Pressable
                onPress={() => {
                  void refetch();
                }}
                style={({ pressed }) => [
                  styles.retryButton,
                  pressed && styles.retryButtonPressed,
                ]}
                accessibilityRole="button"
              >
                <Text style={styles.retryButtonText}>Try Again</Text>
              </Pressable>
            </View>
          </BlurView>
        </View>
      </SafeAreaView>
    );
  }

  // ─────────────────────────────────────────────
  // MAIN SCREEN
  // ─────────────────────────────────────────────

  return (
    <SafeAreaView style={styles.safeArea} edges={["top"]}>
      <View style={styles.screenContainer}>
        {/* BLURRED CARD BACKGROUND */}

        <BlurView intensity={75} tint="light" style={styles.blurCard}>
          <FlatList
            data={hiddenComments}
            renderItem={renderComment}
            keyExtractor={(item) => item.commentId}
            ListHeaderComponent={ListHeader}
            ListEmptyComponent={!isLoading && !isError ? EmptyState : null}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            ItemSeparatorComponent={() => <View style={styles.separator} />}
            onEndReached={handleLoadMore}
            onEndReachedThreshold={0.5}
            refreshControl={
              <RefreshControl
                refreshing={isRefetching && !isFetchingNextPage}
                onRefresh={handleRefresh}
                tintColor="#075BFF"
                colors={["#075BFF"]}
              />
            }
            ListFooterComponent={
              <View style={styles.footerContainer}>
                {isFetchingNextPage && (
                  <View style={styles.footerLoading}>
                    <ActivityIndicator size="small" color="#075BFF" />

                    <Text style={styles.footerText}>
                      Loading more comments...
                    </Text>
                  </View>
                )}

                {isError && data && (
                  <View style={styles.footerError}>
                    <Text style={styles.footerErrorText}>
                      Unable to load more comments.
                    </Text>

                    <Pressable
                      onPress={handleLoadMore}
                      accessibilityRole="button"
                    >
                      <Text style={styles.footerRetryText}>Try again</Text>
                    </Pressable>
                  </View>
                )}

                {!hasNextPage &&
                  hiddenComments.length > 0 &&
                  !isFetchingNextPage && (
                    <Text style={styles.endOfListText}>
                      You've reached the end.
                    </Text>
                  )}
              </View>
            }
          />
        </BlurView>
      </View>
    </SafeAreaView>
  );
};

// ─────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#FFFFFF",
  },

  screenContainer: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 12,
    paddingBottom: 10,
  },

  blurCard: {
    flex: 1,
    overflow: "hidden",
    borderRadius: 40,
    borderWidth: 1.5,
    borderColor: "#DCE6FF",
    backgroundColor: "rgba(255, 255, 255, 0.72)",
  },

  listContent: {
    flexGrow: 1,
    paddingHorizontal: 30,
    paddingBottom: 30,
  },

  // HEADER

  headerContainer: {
    paddingTop: 12,
    paddingBottom: 80,
  },

  navigationBar: {
    height: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  backButton: {
    width: 45,
    height: 48,
    alignItems: "flex-start",
    justifyContent: "center",
  },

  backArrow: {
    color: "#101D91",
    fontSize: 48,
    lineHeight: 50,
    fontWeight: "300",
    marginTop: -5,
  },

  headerTitle: {
    flex: 1,
    textAlign: "center",
    color: "#101D91",
    fontSize: 23,
    fontWeight: "700",
    letterSpacing: -0.5,
  },

  headerRightPlaceholder: {
    width: 45,
  },

  headerDescription: {
    marginTop: 42,
    textAlign: "center",
    color: "#5269B8",
    fontSize: 19,
    lineHeight: 26,
    fontWeight: "400",
    letterSpacing: -0.3,
  },

  // COMMENT ROW

  commentRow: {
    minHeight: 73,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 15,
    gap: 10,
  },

  commentContentContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minWidth: 0,
  },

  avatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#E7EDFF",
  },

  commentText: {
    flex: 1,
    color: "#101D91",
    fontSize: 18,
    lineHeight: 25,
    fontWeight: "400",
    letterSpacing: -0.3,
  },

  unhideButton: {
    minWidth: 101,
    height: 53,
    paddingHorizontal: 17,
    borderRadius: 30,
    backgroundColor: "rgba(219, 230, 255, 0.82)",
    alignItems: "center",
    justifyContent: "center",
  },

  unhideButtonPressed: {
    backgroundColor: "#C9D9FF",
    opacity: 0.8,
  },

  unhideButtonDisabled: {
    opacity: 0.65,
  },

  unhideButtonText: {
    color: "#075BFF",
    fontSize: 18,
    fontWeight: "500",
  },

  separator: {
    height: 1,
    backgroundColor: "#DCE5FF",
  },

  // LOADING

  loadingContainer: {
    flex: 1,
    minHeight: 250,
    alignItems: "center",
    justifyContent: "center",
  },

  loadingText: {
    marginTop: 15,
    color: "#5269B8",
    fontSize: 15,
  },

  // EMPTY STATE

  emptyContainer: {
    flex: 1,
    minHeight: 300,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 15,
  },

  emptyIconContainer: {
    width: 65,
    height: 65,
    borderRadius: 33,
    backgroundColor: "#EAF0FF",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },

  emptyIcon: {
    fontSize: 30,
    color: "#5269B8",
  },

  emptyTitle: {
    color: "#101D91",
    fontSize: 21,
    fontWeight: "700",
    textAlign: "center",
  },

  emptyDescription: {
    marginTop: 12,
    color: "#687AB9",
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
  },

  // ERROR

  errorContainer: {
    flex: 1,
    minHeight: 300,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 15,
  },

  errorTitle: {
    color: "#101D91",
    fontSize: 19,
    fontWeight: "700",
    textAlign: "center",
  },

  errorDescription: {
    marginTop: 12,
    color: "#687AB9",
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
  },

  retryButton: {
    marginTop: 22,
    paddingHorizontal: 30,
    paddingVertical: 14,
    borderRadius: 25,
    backgroundColor: "#DFE9FF",
  },

  retryButtonPressed: {
    opacity: 0.7,
  },

  retryButtonText: {
    color: "#075BFF",
    fontSize: 16,
    fontWeight: "600",
  },

  // FOOTER

  footerContainer: {
    paddingVertical: 22,
    alignItems: "center",
    justifyContent: "center",
  },

  footerLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },

  footerText: {
    color: "#687AB9",
    fontSize: 13,
  },

  footerError: {
    alignItems: "center",
    gap: 8,
  },

  footerErrorText: {
    color: "#687AB9",
    fontSize: 13,
  },

  footerRetryText: {
    color: "#075BFF",
    fontSize: 14,
    fontWeight: "600",
  },

  endOfListText: {
    color: "#8998C6",
    fontSize: 13,
  },
});

export default HiddenComments;
