// @vitest-environment jsdom

import { act, type ReactNode, Suspense, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { report } from "@/lib/analytics-report";

const loaded = vi.hoisted(() => vi.fn());

vi.mock("fumadocs-ui/components/dialog/search-default", () => {
  loaded();
  return {
    default: function FakeDialog({ open }: { open: boolean }): ReactNode {
      const input = useRef<HTMLInputElement>(null);
      useEffect(() => {
        if (open) input.current?.focus();
      }, [open]);
      return (
        <div data-dialog data-open={open}>
          {open ? <input ref={input} aria-label="search" /> : null}
        </div>
      );
    },
  };
});

vi.mock("@/lib/analytics-report", () => ({ report: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { FocusRestoringSearchDialog } = await import("./focus-restoring-search-dialog");

let root: Root | undefined;

afterEach(() => {
  vi.mocked(report).mockClear();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

async function renderDialog(open: boolean): Promise<void> {
  await act(async () => {
    root?.render(
      <Suspense fallback={null}>
        <FocusRestoringSearchDialog open={open} onOpenChange={() => undefined} />
      </Suspense>,
    );
  });
}

function setup(): { opener: HTMLButtonElement; other: HTMLButtonElement } {
  const opener = document.createElement("button");
  const other = document.createElement("button");
  const container = document.createElement("div");
  document.body.append(opener, other, container);
  root = createRoot(container);
  return { opener, other };
}

describe("FocusRestoringSearchDialog", () => {
  it("does not load the dialog chunk while it has never been opened", async () => {
    setup();
    await renderDialog(false);
    expect(loaded).not.toHaveBeenCalled();
    expect(document.querySelector("[data-dialog]")).toBeNull();
  });

  it("loads it on the first open, hands focus back on close, and keeps it mounted", async () => {
    const { opener } = setup();
    await renderDialog(false);
    opener.focus();
    await renderDialog(true);
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-dialog][data-open="true"]')).not.toBeNull();
    await renderDialog(false);
    expect(document.activeElement).toBe(opener);
    expect(document.querySelector('[data-dialog][data-open="false"]')).not.toBeNull();
  });

  it("returns focus to the element that opened search when it closes", async () => {
    const { opener } = setup();
    opener.focus();
    await renderDialog(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("search");
    await renderDialog(false);
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to whatever was focused when the hotkey opened it, on every reopen", async () => {
    const { opener, other } = setup();
    opener.focus();
    await renderDialog(true);
    await renderDialog(false);
    other.focus();
    await renderDialog(true);
    await renderDialog(false);
    expect(document.activeElement).toBe(other);
  });

  it("leaves focus alone when the opener has left the page", async () => {
    const { opener } = setup();
    opener.focus();
    await renderDialog(true);
    opener.remove();
    await renderDialog(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("reports search_open once per opening and nothing on close or while closed", async () => {
    setup();
    await renderDialog(false);
    expect(report).not.toHaveBeenCalled();
    await renderDialog(true);
    expect(report).toHaveBeenCalledExactlyOnceWith("search_open");
    await renderDialog(false);
    await renderDialog(true);
    expect(report).toHaveBeenCalledTimes(2);
  });
});
