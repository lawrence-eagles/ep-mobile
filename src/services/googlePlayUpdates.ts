import * as InAppUpdates from "expo-in-app-updates";
import { Platform } from "react-native";

export type PlayUpdateInfo = Awaited<
  ReturnType<typeof InAppUpdates.checkForUpdate>
>;

export const googlePlayUpdates = {
  isSupported(): boolean {
    return Platform.OS === "android" && !__DEV__;
  },

  async check(): Promise<PlayUpdateInfo | null> {
    if (!this.isSupported()) {
      return null;
    }

    return InAppUpdates.checkForUpdate();
  },

  async startImmediate(): Promise<boolean> {
    return InAppUpdates.startUpdate(true);
  },

  async startFlexible(): Promise<boolean> {
    return InAppUpdates.startUpdate(false, {
      autoComplete: false,
    });
  },

  async completeFlexible(): Promise<boolean> {
    return InAppUpdates.completeUpdate();
  },

  addDownloadedListener(callback: () => void) {
    return InAppUpdates.addUpdateListener("updateDownloaded", callback);
  },

  addCancelledListener(callback: () => void) {
    return InAppUpdates.addUpdateListener("updateCancelled", callback);
  },
};
