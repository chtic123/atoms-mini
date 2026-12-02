import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";

const TEST_SITE_KEY = "1x00000000000000000000AA";
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || (import.meta.env.DEV ? TEST_SITE_KEY : "");

type Props = {
  onToken: (token: string | null) => void;
};

export default function TurnstileWidget({ onToken }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!SITE_KEY || !containerRef.current) {
      setStatus("error");
      onToken(null);
      return;
    }

    let widgetId: string | undefined;
    let script = document.querySelector<HTMLScriptElement>("[data-atoms-turnstile]");
    let createdScript = false;

    const renderWidget = () => {
      if (!window.turnstile || !containerRef.current || widgetId) return;
      widgetId = window.turnstile.render(containerRef.current, {
        sitekey: SITE_KEY,
        action: "atoms_generate",
        theme: "light",
        size: "flexible",
        callback: (token) => {
          setStatus("ready");
          onToken(token);
        },
        "error-callback": () => {
          setStatus("error");
          onToken(null);
        },
        "expired-callback": () => onToken(null),
      });
      setStatus("ready");
    };

    if (window.turnstile) {
      renderWidget();
    } else if (script) {
      script.addEventListener("load", renderWidget);
    } else {
      script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.dataset.atomsTurnstile = "true";
      script.addEventListener("load", renderWidget);
      script.addEventListener("error", () => setStatus("error"));
      document.head.appendChild(script);
      createdScript = true;
    }

    return () => {
      if (script) script.removeEventListener("load", renderWidget);
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
      onToken(null);
      if (createdScript && script?.isConnected) script.remove();
    };
  }, [onToken]);

  if (!SITE_KEY) {
    return (
      <div className="turnstile-note turnstile-missing">
        <ShieldCheck size={16} />
        <span>部署前需设置 Turnstile Site Key</span>
      </div>
    );
  }

  return (
    <div className="turnstile-wrap">
      <div ref={containerRef} className="turnstile-box" />
      {status === "error" && (
        <p className="turnstile-error">验证组件暂不可用。确认网络已连接并重试。</p>
      )}
    </div>
  );
}
