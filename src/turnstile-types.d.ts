export {};

declare global {
  interface TurnstileOptions {
    sitekey: string;
    action?: string;
    theme?: "light" | "dark" | "auto";
    size?: "normal" | "compact" | "flexible";
    callback?: (token: string) => void;
    "error-callback"?: () => void;
    "expired-callback"?: () => void;
  }

  interface TurnstileApi {
    render(container: HTMLElement, options: TurnstileOptions): string;
    remove(widgetId: string): void;
    reset(widgetId?: string): void;
  }

  interface Window {
    turnstile?: TurnstileApi;
  }
}
