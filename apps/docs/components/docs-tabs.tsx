"use client";

import { Tabs } from "fumadocs-ui/components/tabs";
import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

const DOCS_TABS_CLASS = "vk-docs-tabs";

const START_EDGE = 16;
const END_EDGE = 48;

export function revealActiveTab(list: HTMLElement): void {
  const active = list.querySelector<HTMLElement>('[role="tab"][data-active]');
  if (active === null) return;
  const listBox = list.getBoundingClientRect();
  const tabBox = active.getBoundingClientRect();
  if (tabBox.left < listBox.left) {
    list.scrollLeft -= listBox.left - tabBox.left + START_EDGE;
  } else if (tabBox.right > listBox.right) {
    list.scrollLeft += tabBox.right - listBox.right + END_EDGE;
  }
}

const ARROW_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

export function activateOnKeyboardFocus(list: HTMLElement): () => void {
  let byKeyboard = false;
  const onKeyDown = (event: KeyboardEvent) => {
    byKeyboard = ARROW_KEYS.has(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (byKeyboard) setTimeout(() => (byKeyboard = false), 0);
  };
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!byKeyboard || !(target instanceof HTMLElement) || target.getAttribute("role") !== "tab") {
      return;
    }
    byKeyboard = false;
    if (!target.hasAttribute("data-active")) target.click();
  };
  const onPointerDown = () => {
    byKeyboard = false;
  };
  list.addEventListener("keydown", onKeyDown);
  list.addEventListener("focusin", onFocusIn);
  list.addEventListener("pointerdown", onPointerDown);
  return () => {
    list.removeEventListener("keydown", onKeyDown);
    list.removeEventListener("focusin", onFocusIn);
    list.removeEventListener("pointerdown", onPointerDown);
  };
}

export function DocsTabs({ className, ...props }: ComponentProps<typeof Tabs>): ReactNode {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = root.current?.querySelector<HTMLElement>(':scope > [role="tablist"]');
    if (list === null || list === undefined) return;
    revealActiveTab(list);
    const observer = new MutationObserver(() => revealActiveTab(list));
    observer.observe(list, { subtree: true, attributeFilter: ["data-active"] });
    const stopActivating = activateOnKeyboardFocus(list);
    return () => {
      observer.disconnect();
      stopActivating();
    };
  }, []);

  return <Tabs {...props} ref={root} className={cn(DOCS_TABS_CLASS, className)} />;
}
