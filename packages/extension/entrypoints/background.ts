import { startConnection } from "../src/bg/connection";
import { watchPageAnswers, watchPanic } from "../src/bg/approvals";
import { attachingItem, fileStore } from "../src/bg/state";

export default defineBackground(() => {
  startConnection();
  watchPanic();
  watchPageAnswers();
  // Nothing is attaching when the background (re)starts.
  void attachingItem.setValue([]).then(() => fileStore.purge());
  browser.alarms.create("purge-files", { periodInMinutes: 60 });
  browser.alarms.onAlarm.addListener((alarm) => alarm.name === "purge-files" && void fileStore.purge());
  browser.runtime.onInstalled.addListener((details) => {
    if (details.reason === "install") browser.tabs.create({ url: browser.runtime.getURL("/onboarding.html" as never) });
  });
});
