"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { useOfflineShellReady } from "./use-offline-shell-ready";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const InstallContext = createContext<{
  canPrompt: boolean;
  message: string | null;
  install: () => Promise<void>;
} | null>(null);

const installationStarted =
  "Chrome started installing Momentum. Check your Android launcher when it finishes.";

export function PwaInstallProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    function capturePrompt(event: Event) {
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
      setMessage(null);
    }
    function installStarted() {
      setPrompt(null);
      setMessage(installationStarted);
    }
    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", installStarted);
    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", installStarted);
    };
  }, []);

  async function install() {
    if (!prompt) return;
    setPrompt(null);
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      setMessage(
        outcome === "accepted"
          ? installationStarted
          : "Install was dismissed. You can try again from the Chrome menu.",
      );
    } catch {
      setMessage("Chrome could not open the install prompt. Try its menu.");
    }
  }

  return (
    <InstallContext.Provider
      value={{ canPrompt: prompt !== null, message, install }}
    >
      {children}
    </InstallContext.Provider>
  );
}

type PageMode =
  "checking" | "installed" | "development" | "insecure" | "browser";

function readPageMode(display: MediaQueryList): PageMode {
  if (display.matches) return "installed";
  const { hostname, protocol } = window.location;
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    return "development";
  }
  return protocol === "https:" && window.isSecureContext
    ? "browser"
    : "insecure";
}

export function PwaInstallAction() {
  const installState = useContext(InstallContext);
  const shell = useOfflineShellReady();
  const [mode, setMode] = useState<PageMode>("checking");

  useEffect(() => {
    const display = window.matchMedia("(display-mode: standalone)");
    function update() {
      setMode(readPageMode(display));
    }
    update();
    display.addEventListener("change", update);
    return () => display.removeEventListener("change", update);
  }, []);

  const available =
    mode === "browser" && shell === "ready" && installState?.canPrompt;
  let message = "Checking this browser for install support…";
  if (mode === "installed") message = "Momentum is open in installed mode.";
  else if (installState?.message) message = installState.message;
  else if (mode === "development")
    message =
      "Localhost is for development. Open the private HTTPS address on your phone.";
  else if (mode === "insecure")
    message =
      "Open the trusted private HTTPS address in Android Chrome to install.";
  else if (mode === "browser" && shell === "unavailable")
    message =
      "The offline pages are unavailable. Reopen Momentum on the trusted network.";
  else if (mode === "browser" && shell === "ready")
    message = available
      ? "Offline pages are ready. You can install Momentum."
      : "Offline pages are ready. Try Install in the Chrome menu.";

  return (
    <section className="pwa-install-actions" aria-label="Android setup">
      <p className="pwa-install-status" role="status">
        {message}
      </p>
      {available && (
        <button
          className="primary-button"
          type="button"
          onClick={() => void installState.install()}
        >
          Install app
        </button>
      )}
      {mode !== "installed" && (
        <ol className="pwa-install-steps">
          <li>
            Open the private HTTPS address in Android Chrome. If you see a
            certificate warning, verify the public CA with the operator before
            installing it in Android Settings.
          </li>
          <li>
            In the Chrome three-dot menu, choose <strong>Install</strong> under
            <strong> Install and create shortcut</strong>.
          </li>
          <li>
            Look for Momentum in the Android app drawer. Open it once while
            connected.
          </li>
        </ol>
      )}
    </section>
  );
}
