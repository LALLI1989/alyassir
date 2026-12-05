/**
 * Several windows of the program on one computer (owner decision 05/12/2026): a right click on a
 * page link ("open in another window") opens that page in a new window, which shares the session
 * of the first one (no second sign-in). The page travels in the address: #view=<page as JSON>.
 */
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { adapter } from "../adapters";
import type { Page } from "../screens/Shell";

const VIEW = /(?:^#|&)view=([^&]*)/;

/** The page this window was opened on, or null for the first window of the program. */
export function viewFromLocation(): Page | null {
  const match = VIEW.exec(window.location.hash);
  if (!match?.[1]) return null;
  try {
    const page = JSON.parse(decodeURIComponent(match[1])) as unknown;
    return typeof page === "object" && page !== null && typeof (page as { kind?: unknown }).kind === "string" ? (page as Page) : null;
  } catch {
    return null;
  }
}

/** An extra window: it never shows the sign-in screen, it closes when the session ends. */
export const isExtraWindow = viewFromLocation() !== null;

/** Marks an element that opens a page, so that a right click offers to open it in another window. */
export function openAttr(page: Page): { "data-open-page": string } {
  return { "data-open-page": JSON.stringify(page) };
}

/** The small menu of a right click on a page link. Other right clicks keep their usual menu. */
export function OpenInWindowMenu() {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{ x: number; y: number; view: string } | null>(null);

  useEffect(() => {
    const onMenu = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-open-page]") : null;
      const view = target?.dataset.openPage;
      if (!view) {
        setMenu(null);
        return;
      }
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, view });
    };
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("contextmenu", onMenu);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("contextmenu", onMenu);
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", close, true);
    };
  }, []);

  if (!menu) return null;
  const view = menu.view;
  return (
    <div
      role="menu"
      data-testid="open-menu"
      className="fixed z-50 min-w-52 rounded-md border bg-card p-1 text-card-foreground shadow-md"
      style={{ top: Math.min(menu.y, window.innerHeight - 48), left: Math.max(4, Math.min(menu.x, window.innerWidth - 220)) }}
    >
      <button
        type="button"
        role="menuitem"
        autoFocus
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-accent [&_svg]:size-4"
        onClick={() => {
          setMenu(null);
          void adapter.openWindow(view);
        }}
      >
        <ExternalLink />
        {t("shell.openInNewWindow")}
      </button>
    </div>
  );
}
