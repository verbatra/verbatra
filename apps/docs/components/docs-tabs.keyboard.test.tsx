// @vitest-environment jsdom

import { Tab } from "fumadocs-ui/components/tabs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DocsTabs } from "./docs-tabs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const ITEMS = ["Claude Code", "Codex", "Cursor"];

async function mount(): Promise<HTMLElement[]> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <DocsTabs items={ITEMS}>
        {ITEMS.map((item) => (
          <Tab key={item} value={item} keepMounted>
            <p>{item}</p>
          </Tab>
        ))}
      </DocsTabs>,
    );
  });
  return Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'));
}

async function press(target: HTMLElement, key: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const activeLabel = () => document.querySelector('[role="tab"][data-active]')?.textContent;

describe("DocsTabs keyboard", () => {
  it("selects the next tab on ArrowRight, as Fumadocs 16 did, instead of only moving focus", async () => {
    const tabs = await mount();
    await act(async () => tabs[0]?.focus());
    expect(activeLabel()).toBe("Claude Code");
    await press(tabs[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(tabs[1]);
    expect(activeLabel()).toBe("Codex");
  });

  it("selects the previous tab on ArrowLeft and the ends on Home and End", async () => {
    const tabs = await mount();
    await act(async () => tabs[1]?.focus());
    await press(tabs[1] as HTMLElement, "ArrowLeft");
    expect(activeLabel()).toBe("Claude Code");
    await press(document.activeElement as HTMLElement, "End");
    expect(activeLabel()).toBe("Cursor");
    await press(document.activeElement as HTMLElement, "Home");
    expect(activeLabel()).toBe("Claude Code");
  });

  it("does not select a tab that is only focused without an arrow key", async () => {
    const tabs = await mount();
    await act(async () => tabs[2]?.focus());
    expect(activeLabel()).toBe("Claude Code");
  });

  it("does not select a tab focused later, after an arrow key that moved no focus", async () => {
    const tabs = await mount();
    await act(async () => tabs[0]?.focus());
    await press(tabs[0] as HTMLElement, "ArrowUp");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => tabs[2]?.focus());
    expect(activeLabel()).toBe("Claude Code");
  });

  it("does not select a tab for an Alt+Arrow chord", async () => {
    const tabs = await mount();
    await act(async () => tabs[0]?.focus());
    await act(async () => {
      tabs[0]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }),
      );
      tabs[2]?.focus();
    });
    expect(activeLabel()).toBe("Claude Code");
  });
});
