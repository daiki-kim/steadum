/**
 * Google Identity Services (`google.accounts.id`), shared by the sign-in
 * screen and the re-authentication before withdrawal (B-051).
 */

/** The part of Google Identity Services this app uses. */
export type GoogleIdentityServices = {
  initialize(options: {
    client_id: string;
    callback: (response: { credential: string }) => void;
    ux_mode?: "popup";
    auto_select?: boolean;
    /** Copied by Google into the ID token's `nonce` claim (re-authentication sends the server's). */
    nonce?: string;
  }): void;
  renderButton(host: HTMLElement, options: Record<string, unknown>): void;
};

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentityServices } };
  }
}

const GIS_SRC = "https://accounts.google.com/gsi/client";

/** Loads the GIS script once; rejects when it is blocked or offline. */
export function loadGoogleIdentityServices(): Promise<GoogleIdentityServices> {
  const ready = () => window.google?.accounts?.id;
  if (ready()) return Promise.resolve(ready()!);
  return new Promise((resolve, reject) => {
    document.querySelector(`script[src="${GIS_SRC}"]`)?.remove();
    const script = document.createElement("script");
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () => {
      const gis = ready();
      if (gis) resolve(gis);
      else reject(new Error("Google Identity Services did not initialize"));
    };
    script.onerror = () => reject(new Error("Google Identity Services could not be loaded"));
    document.head.append(script);
  });
}
