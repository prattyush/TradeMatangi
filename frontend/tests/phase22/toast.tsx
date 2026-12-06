import React from "react";
import { createRoot } from "react-dom/client";
import NotificationCenter, { NotificationHeadline } from "../../src/components/NotificationCenter";
import GuardRailPopup from "../../src/components/GuardRailPopup";
import { flashError, flashGuardrail, flashMessage, setNotificationAccount } from "../../src/services/notifications";

// The notification host as the website mounts it: a history button in the header and the toasts under it. `window.flash*` raise messages.
const w = window as any;
setNotificationAccount("tester", "test");
w.flashError = (message: string, source = "Order") => flashError(new Error(message), source);
w.flashGuardrail = flashGuardrail;
w.flashMessage = flashMessage;
const params = new URLSearchParams(location.search);
createRoot(document.getElementById("test-root")!).render(
  <>
    <header style={{ height: 44, display: "flex", alignItems: "center", padding: "0 12px" }}><NotificationHeadline onOpenHistory={() => undefined} /></header>
    <NotificationCenter showLauncher={false} />
    {params.get("ban") && <GuardRailPopup type="BAN" reason="Daily loss limit reached" />}
  </>,
);
