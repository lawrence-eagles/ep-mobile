import { getHiddenCommentsQueryKey } from "@/hooks/useUnhideCommentsInfiniteScroll";
import { authClient } from "@/lib/auth-client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BlurView } from "expo-blur";
import * as Clipboard from "expo-clipboard";
import { useRouter, type Href } from "expo-router";
import type { LucideIcon } from "lucide-react-native";
import { Ban, Copy, EyeOff, TriangleAlert } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

// ============================================================
// TYPES
// ============================================================

export type CommentContentType = "comment" | "reply";

export interface CommentActionSheetProps {
  /**
   * Controls whether the sheet is visible.
   */
  visible: boolean;

  /**
   * ID of the selected comment or reply.
   */
  commentId: string;

  /**
   * Text of the selected comment or reply.
   */
  commentText: string;

  /**
   * ID of the user who authored the selected comment or reply.
   */
  commentAuthorId: string;

  /**
   * Optional name of the comment author.
   * Used when displaying the block confirmation.
   */
  commentAuthorName?: string;

  /**
   * Identifies whether the selected content is a comment or reply.
   */
  contentType?: CommentContentType;

  /**
   * Called when the sheet should close.
   */
  onClose: () => void;

  /**
   * Executes the authenticated block-user operation.
   *
   * The parent should call the existing Eaglespress
   * block-user API/service here.
   */
  onBlockUser: (userId: string) => Promise<void>;

  /**
   * Executes the authenticated hide-comment operation.
   *
   * The parent should call:
   * POST /api/v1/comments/:commentId/hide
   */
  onHideComment: (commentId: string) => Promise<void>;

  /**
   * Optional callback after successfully copying content.
   */
  onCopySuccess?: () => void;

  /**
   * Optional callback after successfully blocking a user.
   */
  onBlockSuccess?: () => void;

  /**
   * Optional callback after successfully hiding a comment.
   */
  onHideSuccess?: () => void;
}

/**
 * Ownership information for the currently displayed action sheet.
 *
 * A generation changes whenever the selected sheet session changes.
 * Mutations capture the generation at submission time.
 */
interface SheetOwnership {
  visible: boolean;
  commentId: string;
  commentAuthorId: string;
  contentType: CommentContentType;
  generation: number;
}

/**
 * Variables captured by a hide mutation.
 *
 * These values remain associated with the original mutation even
 * if the component receives different props before it resumes.
 */
interface HideMutationVariables {
  commentId: string;
  generation: number;
  userId: string | null;
}

/**
 * Removes a comment/reply from cached React Query data without requiring
 * the query to be enabled or refetched.
 *
 * Handles arrays, paginated query data, and nested comment/reply collections
 * while preserving unrelated data and pagination metadata.
 */
function removeCommentFromCachedData(
  data: unknown,
  commentId: string,
): unknown {
  if (Array.isArray(data)) {
    return data
      .filter(
        (item) =>
          !(
            item !== null &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            "id" in item &&
            item.id === commentId
          ),
      )
      .map((item) => removeCommentFromCachedData(item, commentId));
  }

  if (data === null || typeof data !== "object") {
    return data;
  }

  const record = data as Record<string, unknown>;

  if (record.id === commentId) {
    return undefined;
  }

  let hasChanges = false;
  const updatedRecord: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    const updatedValue = removeCommentFromCachedData(value, commentId);

    if (updatedValue !== value) {
      hasChanges = true;
    }

    if (updatedValue !== undefined) {
      updatedRecord[key] = updatedValue;
    } else {
      hasChanges = true;
    }
  }

  return hasChanges ? updatedRecord : data;
}

// ============================================================
// COMPONENT
// ============================================================

const CommentActionSheet = ({
  visible,
  commentId,
  commentText,
  commentAuthorId,
  commentAuthorName,
  contentType = "comment",
  onClose,
  onBlockUser,
  onHideComment,
  onCopySuccess,
  onBlockSuccess,
  onHideSuccess,
}: CommentActionSheetProps) => {
  const router = useRouter();

  const queryClient = useQueryClient();

  // ==========================================================
  // AUTHENTICATED USER
  // ==========================================================

  const { data: session } = authClient.useSession();

  const userId = session?.user?.id ?? null;

  const { width, height } = useWindowDimensions();

  const [isBlocking, setIsBlocking] = useState(false);

  const [isCopying, setIsCopying] = useState(false);

  /**
   * Prevents multiple clipboard operations from starting before
   * React has rendered the updated isCopying state.
   */
  const copyInFlightRef = useRef(false);

  // ==========================================================
  // SHEET OWNERSHIP
  // ==========================================================

  /**
   * Tracks which action-sheet session currently owns the UI.
   *
   * The generation changes when:
   * - The sheet becomes visible or invisible.
   * - A different comment/reply is selected.
   * - A different author is selected.
   * - The content type changes.
   *
   * This prevents an old paused mutation from affecting a newer sheet.
   */
  const sheetOwnershipRef = useRef<SheetOwnership>({
    visible,
    commentId,
    commentAuthorId,
    contentType,
    generation: 0,
  });

  /**
   * Synchronize ownership with the current props.
   *
   * This also handles dismissals or selection changes initiated
   * by the parent component rather than this action sheet.
   */
  const currentOwnership = sheetOwnershipRef.current;

  if (
    currentOwnership.visible !== visible ||
    currentOwnership.commentId !== commentId ||
    currentOwnership.commentAuthorId !== commentAuthorId ||
    currentOwnership.contentType !== contentType
  ) {
    sheetOwnershipRef.current = {
      visible,
      commentId,
      commentAuthorId,
      contentType,
      generation: currentOwnership.generation + 1,
    };
  }

  /**
   * Checks whether an asynchronous operation still belongs to the
   * currently visible action-sheet session.
   */
  const ownsCurrentSheet = useCallback(
    (generation: number, targetCommentId: string): boolean => {
      const ownership = sheetOwnershipRef.current;

      return (
        ownership.visible &&
        ownership.generation === generation &&
        ownership.commentId === targetCommentId
      );
    },
    [],
  );

  /**
   * Dismisses the current sheet and immediately invalidates its ownership.
   *
   * Updating the ref synchronously is important. It prevents a paused
   * mutation or asynchronous operation from being considered the owner
   * after dismissal.
   */
  const closeCurrentSheet = useCallback(() => {
    const ownership = sheetOwnershipRef.current;

    if (ownership.visible) {
      sheetOwnershipRef.current = {
        ...ownership,
        visible: false,
        generation: ownership.generation + 1,
      };
    }

    onClose();
  }, [onClose]);

  // ==========================================================
  // RESPONSIVE DIMENSIONS
  // ==========================================================

  const horizontalPadding = Math.min(width * 0.055, 24);

  const iconCircleSize = Math.min(Math.max(width * 0.19, 64), 88);

  const iconSize = Math.min(Math.max(width * 0.09, 32), 42);

  // ==========================================================
  // HIDE COMMENT MUTATION
  // ==========================================================

  const hideCommentMutation = useMutation<void, unknown, HideMutationVariables>(
    {
      mutationFn: async (variables): Promise<void> => {
        // Always use the comment ID captured when the mutation
        // was submitted, never the component's potentially newer props.
        await onHideComment(variables.commentId);
      },

      onSuccess: (_data, variables) => {
        const targetCommentId = variables.commentId;

        // ------------------------------------------------------
        // CACHE REMOVAL
        // ------------------------------------------------------

        /**
         * Cache updates must run regardless of whether the original
         * action sheet is still visible or owns the UI.
         *
         * This ensures that a successfully hidden comment is removed
         * even when its original sheet was dismissed while offline.
         */

        queryClient.setQueriesData<unknown>(
          { queryKey: ["comments"] },
          (cachedData: unknown) =>
            removeCommentFromCachedData(cachedData, targetCommentId),
        );

        queryClient.setQueriesData<unknown>(
          { queryKey: ["replies"] },
          (cachedData: unknown) =>
            removeCommentFromCachedData(cachedData, targetCommentId),
        );

        // ------------------------------------------------------
        // OWNERSHIP CHECK
        // ------------------------------------------------------

        /**
         * Only the action sheet that initiated this mutation
         * is allowed to perform completion-time UI effects.
         *
         * If the original sheet was dismissed, or another comment's
         * sheet is now visible, stop here.
         *
         * Cache removal and invalidation above are intentionally
         * unaffected by this ownership check.
         */

        const stillOwnsSheet = ownsCurrentSheet(
          variables.generation,
          targetCommentId,
        );

        if (stillOwnsSheet) {
          // Close only the sheet that initiated this mutation.
          closeCurrentSheet();

          onHideSuccess?.();

          Alert.alert(
            "Comment hidden",
            `This ${contentType} has been hidden successfully.`,
          );
        }

        // ------------------------------------------------------
        // BACKGROUND CACHE INVALIDATION
        // ------------------------------------------------------

        /**
         * Always invalidate matching queries, even if the original
         * action sheet no longer owns the UI.
         *
         * Invalidate the account-specific hidden-comments cache
         * belonging to the user who initiated this mutation.
         *
         * A failed or stalled refetch cannot keep the mutation
         * pending because this promise is not awaited.
         */

        const invalidationPromises = [
          queryClient.invalidateQueries({
            queryKey: ["comments"],
          }),

          queryClient.invalidateQueries({
            queryKey: ["replies"],
          }),
        ];

        if (variables.userId) {
          invalidationPromises.push(
            queryClient.invalidateQueries({
              queryKey: getHiddenCommentsQueryKey(variables.userId),
            }),
          );
        }

        void Promise.all(invalidationPromises).catch((error: unknown) => {
          console.error(
            "[CommentActionSheet] Background comment cache refresh failed:",
            error,
          );
        });
      },

      onError: (error: unknown, variables) => {
        console.error("[CommentActionSheet] Failed to hide comment:", error);

        /**
         * Do not display an old mutation's error alert over a
         * newer action sheet.
         */
        const stillOwnsSheet = ownsCurrentSheet(
          variables.generation,
          variables.commentId,
        );

        if (!stillOwnsSheet) {
          return;
        }

        const message =
          error instanceof Error
            ? error.message
            : "Something went wrong while hiding this comment.";

        Alert.alert("Unable to hide comment", message);
      },
    },
  );

  // ==========================================================
  // PROCESSING STATE
  // ==========================================================

  /**
   * Keep action buttons locked while any operation is in progress.
   *
   * Including isCopying prevents Hide, Block, or Report from starting
   * while the clipboard operation is still pending.
   */
  const isProcessing = isBlocking || isCopying || hideCommentMutation.isPending;

  /**
   * A paused mutation has not started its network request yet.
   *
   * Permit dismissal while a hide mutation is paused, but keep
   * dismissal locked while an actual hide request is running.
   *
   * Copy is included because its asynchronous completion must not
   * overlap with another action initiated from this sheet.
   */
  const isDismissalBlocked =
    isBlocking ||
    isCopying ||
    (hideCommentMutation.isPending && !hideCommentMutation.isPaused);

  // ==========================================================
  // RESET LOADING STATE WHEN THE SHEET CLOSES
  // ==========================================================

  useEffect(() => {
    if (!visible) {
      setIsBlocking(false);
    }
  }, [visible]);

  // ==========================================================
  // CLOSE ACTION SHEET
  // ==========================================================

  const handleClose = useCallback(() => {
    if (isDismissalBlocked) {
      return;
    }

    closeCurrentSheet();
  }, [isDismissalBlocked, closeCurrentSheet]);

  // ==========================================================
  // COPY COMMENT OR REPLY
  // ==========================================================

  const handleCopy = useCallback(async () => {
    if (isProcessing || copyInFlightRef.current) {
      return;
    }

    /**
     * Capture the ownership of the sheet at the moment Copy starts.
     *
     * If the parent changes the selected comment while the clipboard
     * operation is pending, this operation must not close the new sheet.
     */
    const ownership = sheetOwnershipRef.current;

    if (!ownership.visible || ownership.commentId !== commentId) {
      return;
    }

    const copyGeneration = ownership.generation;
    const targetCommentId = ownership.commentId;

    // Lock synchronously before awaiting the clipboard operation.
    copyInFlightRef.current = true;
    setIsCopying(true);

    try {
      await Clipboard.setStringAsync(commentText);

      /**
       * Only perform completion-time UI effects if the original
       * sheet still owns the UI.
       */
      const stillOwnsSheet = ownsCurrentSheet(copyGeneration, targetCommentId);

      if (!stillOwnsSheet) {
        return;
      }

      closeCurrentSheet();

      onCopySuccess?.();

      Alert.alert(
        "Copied",
        `${contentType === "reply" ? "Reply" : "Comment"} copied to clipboard.`,
      );
    } catch (error) {
      console.error("[CommentActionSheet] Failed to copy content:", error);

      /**
       * Avoid displaying an old Copy error over a newer sheet.
       */
      const stillOwnsSheet = ownsCurrentSheet(copyGeneration, targetCommentId);

      if (!stillOwnsSheet) {
        return;
      }

      Alert.alert(
        "Unable to copy",
        "Something went wrong while copying this content. Please try again.",
      );
    } finally {
      copyInFlightRef.current = false;
      setIsCopying(false);
    }
  }, [
    commentId,
    commentText,
    contentType,
    isProcessing,
    ownsCurrentSheet,
    closeCurrentSheet,
    onCopySuccess,
  ]);

  // ==========================================================
  // REPORT COMMENT OR REPLY
  // ==========================================================

  const handleReport = useCallback(() => {
    if (isProcessing) {
      return;
    }

    try {
      // Close the action sheet before navigating.
      closeCurrentSheet();

      router.push({
        pathname: "/ugc/report-comment",
        params: {
          commentId,
          reportedUserId: commentAuthorId,
          contentType,
        },
      } as Href);
    } catch (error) {
      console.error("[CommentActionSheet] Report navigation failed:", error);

      Alert.alert(
        "Unable to continue",
        "Could not open the report screen. Please try again.",
      );
    }
  }, [
    commentId,
    commentAuthorId,
    contentType,
    isProcessing,
    closeCurrentSheet,
    router,
  ]);

  // ==========================================================
  // HIDE COMMENT OR REPLY
  // ==========================================================

  const handleHide = useCallback(() => {
    if (isProcessing) {
      return;
    }

    /**
     * Capture the ownership generation and comment ID at the exact
     * moment the mutation is submitted.
     *
     * Also capture the authenticated user ID so the successful
     * mutation invalidates the correct account's hidden-comments cache,
     * even if the authenticated account changes before completion.
     *
     * These values survive offline pauses and later prop changes.
     */
    const ownership = sheetOwnershipRef.current;

    if (!ownership.visible || ownership.commentId !== commentId) {
      return;
    }

    hideCommentMutation.mutate({
      commentId,
      generation: ownership.generation,
      userId,
    });
  }, [hideCommentMutation, isProcessing, commentId, userId]);

  // ==========================================================
  // EXECUTE BLOCK USER OPERATION
  // ==========================================================

  const executeBlock = useCallback(async () => {
    if (isProcessing) {
      return;
    }

    setIsBlocking(true);

    try {
      await onBlockUser(commentAuthorId);

      closeCurrentSheet();

      onBlockSuccess?.();

      Alert.alert(
        "User blocked",
        `${commentAuthorName || "This user"} has been blocked successfully.`,
      );
    } catch (error) {
      console.error("[CommentActionSheet] Failed to block user:", error);

      const message =
        error instanceof Error
          ? error.message
          : "Something went wrong while blocking this user.";

      Alert.alert("Unable to block user", message);
    } finally {
      setIsBlocking(false);
    }
  }, [
    commentAuthorId,
    commentAuthorName,
    isProcessing,
    onBlockUser,
    onBlockSuccess,
    closeCurrentSheet,
  ]);

  // ==========================================================
  // BLOCK CONFIRMATION
  // ==========================================================

  const handleBlock = useCallback(() => {
    if (isProcessing) {
      return;
    }

    Alert.alert(
      "Block user?",
      `Are you sure you want to block ${
        commentAuthorName || "this user"
      }? You will no longer see their content.`,
      [
        {
          text: "Cancel",
          style: "cancel",
        },
        {
          text: "Block",
          style: "destructive",
          onPress: () => {
            void executeBlock();
          },
        },
      ],
      {
        cancelable: true,
      },
    );
  }, [commentAuthorName, executeBlock, isProcessing]);

  // ==========================================================
  // ACTION BUTTON
  // ==========================================================

  const renderActionButton = (
    label: string,
    Icon: LucideIcon,
    onPress: () => void,
    accessibilityLabel: string,
  ) => {
    return (
      <Pressable
        onPress={onPress}
        disabled={isProcessing}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{
          disabled: isProcessing,
          busy: isProcessing,
        }}
        style={({ pressed }) => [
          styles.actionButton,
          {
            opacity: isProcessing ? 0.55 : pressed ? 0.75 : 1,
            borderRadius: 36,
          },
        ]}
      >
        <View
          style={[
            styles.iconContainer,
            {
              width: iconCircleSize,
              height: iconCircleSize,
              borderRadius: iconCircleSize / 2,
            },
          ]}
        >
          <Icon size={iconSize} color="#0866E8" strokeWidth={2.7} />
        </View>

        <Text style={styles.actionLabel}>{label}</Text>
      </Pressable>
    );
  };

  // ==========================================================
  // RENDER
  // ==========================================================

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      presentationStyle="overFullScreen"
      onRequestClose={handleClose}
    >
      <View style={styles.modalRoot}>
        {/* ==================================================
            BLURRED BACKGROUND / DISMISSABLE BACKDROP
        ================================================== */}

        <BlurView
          intensity={30}
          tint="dark"
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />

        <Pressable
          style={styles.backdrop}
          onPress={handleClose}
          disabled={isDismissalBlocked}
          accessibilityRole="button"
          accessibilityLabel="Close comment actions"
        />

        {/* ==================================================
            BOTTOM SHEET
        ================================================== */}

        <SafeAreaView
          edges={["bottom"]}
          style={[
            styles.sheetContainer,
            {
              paddingHorizontal: horizontalPadding,
              maxHeight: Math.min(height * 0.88, 800),
            },
          ]}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.sheetContent}
          >
            {/* DRAG INDICATOR */}

            <View style={styles.dragIndicatorContainer}>
              <View style={styles.dragIndicator} />
            </View>

            {/* HEADER */}

            <View style={styles.header}>
              <Text style={styles.title} accessibilityRole="header">
                Choose an action
              </Text>

              <Text style={styles.description}>
                Select what you want to do with this {contentType}.
              </Text>
            </View>

            {/* ACTION BUTTONS */}

            <View style={styles.actionsContainer}>
              {renderActionButton(
                "Copy",
                Copy,
                () => {
                  void handleCopy();
                },
                `Copy ${contentType}`,
              )}

              {renderActionButton(
                "Report",
                TriangleAlert,
                handleReport,
                `Report ${contentType}`,
              )}

              {renderActionButton(
                "Block",
                Ban,
                handleBlock,
                `Block ${commentAuthorName || "comment author"}`,
              )}

              {/* HIDE COMMENT OR REPLY */}

              {renderActionButton(
                "Hide",
                EyeOff,
                handleHide,
                `Hide ${contentType}`,
              )}
            </View>

            {/* CANCEL BUTTON */}

            <Pressable
              onPress={handleClose}
              disabled={isDismissalBlocked}
              accessibilityRole="button"
              accessibilityLabel="Cancel and close action sheet"
              style={({ pressed }) => [
                styles.cancelButton,
                {
                  opacity: isDismissalBlocked ? 0.55 : pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text style={styles.cancelLabel}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
};

// ============================================================
// STYLES
// ============================================================

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "transparent",
  },

  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(13, 30, 65, 0.34)",
  },

  // ----------------------------------------------------------
  // BOTTOM SHEET
  // ----------------------------------------------------------

  sheetContainer: {
    width: "100%",
    alignSelf: "stretch",
    backgroundColor: "#FFFFFF",

    borderTopLeftRadius: 64,
    borderTopRightRadius: 64,

    borderWidth: 1,
    borderColor: "#DCE8FF",

    overflow: "hidden",

    shadowColor: "#1456B8",
    shadowOffset: {
      width: 0,
      height: -8,
    },
    shadowOpacity: 0.12,
    shadowRadius: 24,

    elevation: 20,
  },

  sheetContent: {
    paddingTop: 22,
    paddingBottom: 12,
  },

  // ----------------------------------------------------------
  // DRAG INDICATOR
  // ----------------------------------------------------------

  dragIndicatorContainer: {
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 42,
  },

  dragIndicator: {
    width: 108,
    height: 12,
    borderRadius: 20,
    backgroundColor: "#B7C6E2",
  },

  // ----------------------------------------------------------
  // HEADER
  // ----------------------------------------------------------

  header: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    marginBottom: 26,
  },

  title: {
    fontSize: 30,
    lineHeight: 38,
    fontWeight: "800",
    color: "#101C59",
    textAlign: "center",
    letterSpacing: -0.7,
    marginBottom: 12,
  },

  description: {
    fontSize: 19,
    lineHeight: 27,
    fontWeight: "400",
    color: "#414BC7",
    textAlign: "center",
  },

  // ----------------------------------------------------------
  // ACTION BUTTONS
  // ----------------------------------------------------------

  actionsContainer: {
    width: "100%",
    gap: 16,
    marginBottom: 28,
  },

  actionButton: {
    width: "100%",
    minHeight: 116,

    flexDirection: "row",
    alignItems: "center",

    paddingHorizontal: 42,

    backgroundColor: "#FFFFFF",

    borderWidth: 1.5,
    borderColor: "#E0EBFF",
  },

  iconContainer: {
    alignItems: "center",
    justifyContent: "center",

    backgroundColor: "#E7F0FF",

    flexShrink: 0,
  },

  actionLabel: {
    flex: 1,
    marginLeft: 52,

    fontSize: 27,
    lineHeight: 35,
    fontWeight: "700",

    color: "#101C59",
    letterSpacing: -0.5,
  },

  // ----------------------------------------------------------
  // CANCEL BUTTON
  // ----------------------------------------------------------

  cancelButton: {
    width: "100%",
    minHeight: 100,

    alignItems: "center",
    justifyContent: "center",

    borderRadius: 60,

    backgroundColor: "#E4EEFF",
  },

  cancelLabel: {
    fontSize: 26,
    lineHeight: 34,
    fontWeight: "700",
    color: "#0866E8",
    letterSpacing: -0.4,
  },
});

export default CommentActionSheet;
