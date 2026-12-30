import { useCallback, useEffect, useRef, useState } from "react";

import { Alert, AppState, type AppStateStatus, Platform } from "react-native";

import {
  googlePlayUpdates,
  type PlayUpdateInfo,
} from "@/services/googlePlayUpdates";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export type UpdateStatus =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

// Check for ordinary updates at most every 30 minutes.
const CHECK_INTERVAL = 30 * 60 * 1000;

// -----------------------------------------------------------------------------
// Hook
// -----------------------------------------------------------------------------

export function useGooglePlayUpdates() {
  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<PlayUpdateInfo | null>(null);

  // Prevent concurrent availability checks.
  const checkingRef = useRef(false);

  // Prevent concurrent installation requests.
  const installingRef = useRef(false);

  // Prevent duplicate flexible update requests.
  const flexibleUpdateStartedRef = useRef(false);

  // Track the last successful availability check.
  const lastCheckRef = useRef(0);

  // Track whether the hook is mounted.
  const mountedRef = useRef(false);

  // Invalidate asynchronous work belonging to an earlier effect lifecycle.
  const lifecycleRef = useRef(0);

  // Identify the active availability check.
  const checkRequestRef = useRef(0);

  // ---------------------------------------------------------------------------
  // Complete downloaded flexible update
  // ---------------------------------------------------------------------------

  const installDownloadedUpdate = useCallback(async (): Promise<void> => {
    if (!googlePlayUpdates.isSupported()) {
      return;
    }

    if (installingRef.current || !mountedRef.current) {
      return;
    }

    installingRef.current = true;

    const lifecycleId = lifecycleRef.current;

    const isCurrentLifecycle = () =>
      mountedRef.current && lifecycleRef.current === lifecycleId;

    try {
      setStatus("installing");

      const completed = await googlePlayUpdates.completeFlexible();

      if (!isCurrentLifecycle()) {
        return;
      }

      if (!completed) {
        setStatus("ready");

        Alert.alert(
          "Installation failed",
          "Eaglespress could not complete the downloaded update. Please try again.",
          [
            {
              text: "Cancel",
              style: "cancel",
            },
            {
              text: "Try again",
              onPress: () => {
                void installDownloadedUpdate();
              },
            },
          ],
        );
      }

      // On success, Google Play normally restarts the application.
    } catch (error) {
      console.error("[Google Play Update] Installation failed:", error);

      if (isCurrentLifecycle()) {
        setStatus("ready");

        Alert.alert(
          "Installation failed",
          "Eaglespress could not install the downloaded update. Please try again.",
          [
            {
              text: "Cancel",
              style: "cancel",
            },
            {
              text: "Try again",
              onPress: () => {
                void installDownloadedUpdate();
              },
            },
          ],
        );
      }
    } finally {
      installingRef.current = false;
    }
  }, []);

  // ---------------------------------------------------------------------------
  // Show downloaded update installation prompt
  // ---------------------------------------------------------------------------

  const showUpdateReadyPrompt = useCallback(() => {
    if (!mountedRef.current) {
      return;
    }

    Alert.alert(
      "Eaglespress update ready",
      "The latest update has been downloaded. Restart Eaglespress to finish installing it.",
      [
        {
          text: "Later",
          style: "cancel",
        },
        {
          text: "Restart now",
          onPress: () => {
            void installDownloadedUpdate();
          },
        },
      ],
    );
  }, [installDownloadedUpdate]);

  // ---------------------------------------------------------------------------
  // Update availability check
  // ---------------------------------------------------------------------------

  const checkForUpdates = useCallback(
    async (force = false, resumeOnly = false): Promise<void> => {
      if (!googlePlayUpdates.isSupported()) {
        return;
      }

      if (!mountedRef.current || checkingRef.current) {
        return;
      }

      // Normal checks respect the cooldown.
      // Foreground resume checks bypass it so interrupted immediate updates
      // can be detected and resumed.
      if (
        !force &&
        !resumeOnly &&
        Date.now() - lastCheckRef.current < CHECK_INTERVAL
      ) {
        return;
      }

      checkingRef.current = true;

      const requestId = ++checkRequestRef.current;
      const lifecycleId = lifecycleRef.current;

      const isCurrentRequest = () =>
        mountedRef.current &&
        lifecycleRef.current === lifecycleId &&
        checkRequestRef.current === requestId;

      try {
        if (isCurrentRequest()) {
          setStatus("checking");
        }

        const info = await googlePlayUpdates.check();

        if (!isCurrentRequest()) {
          return;
        }

        if (!info) {
          setStatus("idle");
          return;
        }

        lastCheckRef.current = Date.now();
        setUpdateInfo(info);

        // -------------------------------------------------------------------
        // Resume an interrupted immediate update.
        // -------------------------------------------------------------------

        if (info.updateInProgress) {
          setStatus("installing");

          const started = await googlePlayUpdates.startImmediate();

          if (!isCurrentRequest()) {
            return;
          }

          if (!started) {
            setStatus("error");
          }

          return;
        }

        // -------------------------------------------------------------------
        // A flexible update has finished downloading.
        // -------------------------------------------------------------------

        if (info.readyToInstall) {
          flexibleUpdateStartedRef.current = true;
          setStatus("ready");

          // Restore the installation action when the downloaded update
          // is discovered through an availability check.
          showUpdateReadyPrompt();

          return;
        }

        // -------------------------------------------------------------------
        // Foreground resume checks should not start a new update.
        // -------------------------------------------------------------------

        if (resumeOnly) {
          if (!info.updateAvailable) {
            flexibleUpdateStartedRef.current = false;
            setStatus("idle");
          } else {
            // The update is available, but it is neither in progress
            // nor ready to install. Leave the checking state.
            //
            // Preserve the downloading state if a flexible update
            // was already started.
            setStatus(
              flexibleUpdateStartedRef.current ? "downloading" : "idle",
            );
          }

          return;
        }

        // -------------------------------------------------------------------
        // No update available.
        // -------------------------------------------------------------------

        if (!info.updateAvailable) {
          flexibleUpdateStartedRef.current = false;
          setStatus("idle");

          return;
        }

        // -------------------------------------------------------------------
        // Determine update priority.
        // -------------------------------------------------------------------

        const priority = info.serverPriority ?? 0;

        // -------------------------------------------------------------------
        // Critical update: priority 4 or 5.
        // -------------------------------------------------------------------

        if (priority >= 4) {
          if (!info.immediateAllowed) {
            // Do not silently downgrade a critical update to flexible.
            setStatus("error");

            return;
          }

          setStatus("installing");

          const started = await googlePlayUpdates.startImmediate();

          if (!isCurrentRequest()) {
            return;
          }

          if (!started) {
            setStatus("error");
          }

          return;
        }

        // -------------------------------------------------------------------
        // Normal update: flexible flow.
        // -------------------------------------------------------------------

        if (info.flexibleAllowed) {
          if (flexibleUpdateStartedRef.current) {
            setStatus("downloading");

            return;
          }

          flexibleUpdateStartedRef.current = true;
          setStatus("downloading");

          const started = await googlePlayUpdates.startFlexible();

          if (!isCurrentRequest()) {
            return;
          }

          if (!started) {
            flexibleUpdateStartedRef.current = false;
            setStatus("idle");
          }

          return;
        }

        // -------------------------------------------------------------------
        // Flexible unavailable: immediate fallback.
        // -------------------------------------------------------------------

        if (info.immediateAllowed) {
          setStatus("installing");

          const started = await googlePlayUpdates.startImmediate();

          if (!isCurrentRequest()) {
            return;
          }

          if (!started) {
            setStatus("error");
          }

          return;
        }

        setStatus("idle");
      } catch (error) {
        console.error("[Google Play Update] Check failed:", error);

        if (isCurrentRequest()) {
          flexibleUpdateStartedRef.current = false;
          setStatus("error");
        }
      } finally {
        // An older request must not clear the lock belonging to a newer one.
        if (checkRequestRef.current === requestId) {
          checkingRef.current = false;
        }
      }
    },
    [showUpdateReadyPrompt],
  );

  // ---------------------------------------------------------------------------
  // Flexible update downloaded notification
  // ---------------------------------------------------------------------------

  const handleUpdateDownloaded = useCallback(() => {
    if (!mountedRef.current) {
      return;
    }

    flexibleUpdateStartedRef.current = true;
    setStatus("ready");

    showUpdateReadyPrompt();
  }, [showUpdateReadyPrompt]);

  // ---------------------------------------------------------------------------
  // Update cancellation notification
  // ---------------------------------------------------------------------------

  const handleUpdateCancelled = useCallback(() => {
    console.log("[Google Play Update] User cancelled the update flow.");

    if (!mountedRef.current) {
      return;
    }

    flexibleUpdateStartedRef.current = false;
    setStatus("idle");
  }, []);

  // ---------------------------------------------------------------------------
  // App lifecycle and Google Play listeners
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (
      Platform.OS !== "android" ||
      __DEV__ ||
      !googlePlayUpdates.isSupported()
    ) {
      return;
    }

    mountedRef.current = true;

    const lifecycleId = ++lifecycleRef.current;

    // Register the flexible update downloaded listener.
    const removeDownloadedListener = googlePlayUpdates.addDownloadedListener(
      handleUpdateDownloaded,
    );

    // Register the update cancellation listener.
    const removeCancelledListener = googlePlayUpdates.addCancelledListener(
      handleUpdateCancelled,
    );

    // Perform the initial availability check.
    void checkForUpdates(true);

    // -----------------------------------------------------------------------
    // AppState handling
    // -----------------------------------------------------------------------

    // Explicitly assert the fallback as AppStateStatus to accommodate
    // React Native versions whose AppState.currentState typing is broader.
    let previousState: AppStateStatus = (AppState.currentState ??
      "active") as AppStateStatus;

    const subscription = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        const returnedToForeground =
          /inactive|background/.test(previousState) && nextState === "active";

        previousState = nextState;

        if (returnedToForeground) {
          // Check for interrupted updates without starting an ordinary
          // flexible update again.
          void checkForUpdates(false, true);
        }
      },
    );

    // -----------------------------------------------------------------------
    // Cleanup
    // -----------------------------------------------------------------------

    return () => {
      mountedRef.current = false;

      // Invalidate outstanding asynchronous work from this lifecycle.
      if (lifecycleRef.current === lifecycleId) {
        lifecycleRef.current += 1;
      }

      // Release the checking lock so a later mount can check again.
      checkingRef.current = false;
      checkRequestRef.current += 1;

      subscription.remove();
      removeDownloadedListener();
      removeCancelledListener();
    };
  }, [checkForUpdates, handleUpdateDownloaded, handleUpdateCancelled]);

  // ---------------------------------------------------------------------------
  // Public hook API
  // ---------------------------------------------------------------------------

  return {
    status,

    updateInfo,

    checkForUpdates,

    installDownloadedUpdate,

    updateReady: status === "ready",

    isChecking: status === "checking",

    isDownloading: status === "downloading",

    isInstalling: status === "installing",

    hasError: status === "error",
  };
}
