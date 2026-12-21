import { useCallback, useEffect, useRef, useState } from "react";
import { createCoalescedRunner } from "../client/coalesce.js";
import {
  applyGitDiff,
  applyGitStatus,
  diffScopePath,
  type GitDiffView,
  type GitStatusView,
  type OpenDiff,
  sameDiff,
} from "../client/git-changes.js";
import { rpcClient } from "./api.js";

export function useGitStatus(refreshToken: number): GitStatusView {
  const [view, setView] = useState<GitStatusView>({ kind: "loading" });
  const alive = useRef(true);
  const runner = useRef<ReturnType<typeof createCoalescedRunner> | undefined>(undefined);

  if (runner.current === undefined) {
    runner.current = createCoalescedRunner(async () => {
      const response = await rpcClient.call("git.status", {});
      if (alive.current) {
        setView((previous) => applyGitStatus(previous, response));
      }
    });
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    runner.current?.trigger();
  }, [refreshToken]);

  return view;
}

interface HeldDiff {
  readonly locale: string;
  readonly path: string | undefined;
  readonly view: GitDiffView;
}

interface WantedDiff {
  readonly locale: string;
  readonly path: string | undefined;
}

function sameWanted(first: WantedDiff | undefined, second: WantedDiff | undefined): boolean {
  return first?.locale === second?.locale && first?.path === second?.path;
}

const LOADING_DIFF: GitDiffView = { kind: "loading" };

export function useGitLocaleDiff(
  locale: string | undefined,
  path: string | undefined,
  refreshToken: number,
): GitDiffView | undefined {
  const [held, setHeld] = useState<HeldDiff | undefined>(undefined);
  const alive = useRef(true);
  const wanted = useRef<WantedDiff | undefined>(undefined);
  const runner = useRef<ReturnType<typeof createCoalescedRunner> | undefined>(undefined);

  wanted.current = locale === undefined ? undefined : { locale, path };

  if (runner.current === undefined) {
    runner.current = createCoalescedRunner(async () => {
      const asked = wanted.current;
      if (asked === undefined) {
        return;
      }
      const response = await rpcClient.call("git.localeDiff", {
        locale: asked.locale,
        ...(asked.path === undefined ? {} : { path: asked.path }),
      });
      if (alive.current && sameWanted(wanted.current, asked)) {
        setHeld((previous) => ({
          locale: asked.locale,
          path: asked.path,
          view: applyGitDiff(
            previous !== undefined && sameWanted(previous, asked) ? previous.view : LOADING_DIFF,
            response,
          ),
        }));
      }
    });
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (locale === undefined) {
      setHeld(undefined);
      return;
    }
    runner.current?.trigger();
  }, [locale, path, refreshToken]);

  if (locale === undefined) {
    return undefined;
  }
  return held !== undefined && sameWanted(held, { locale, path }) ? held.view : LOADING_DIFF;
}

const RETURN_DEDUPE_MS = 300;

export function useReturnToPage(onReturn: () => void): void {
  useEffect(() => {
    let last = Number.NEGATIVE_INFINITY;
    function fire(): void {
      const now = Date.now();
      if (now - last >= RETURN_DEDUPE_MS) {
        last = now;
        onReturn();
      }
    }
    function onVisibility(): void {
      if (document.visibilityState === "visible") {
        fire();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", fire);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", fire);
    };
  }, [onReturn]);
}

export interface GitChanges {
  readonly status: GitStatusView;
  readonly diff: GitDiffView | undefined;
  readonly open: OpenDiff | undefined;
  readonly toggle: (target: OpenDiff) => void;
}

export function useGitChanges(refreshToken: number): GitChanges {
  const [open, setOpen] = useState<OpenDiff | undefined>(undefined);
  const [returns, setReturns] = useState(0);
  const onReturn = useCallback(() => setReturns((count) => count + 1), []);
  useReturnToPage(onReturn);
  const token = refreshToken + returns;
  const status = useGitStatus(token);
  const diff = useGitLocaleDiff(open?.locale, diffScopePath(open), token);
  const toggle = useCallback((target: OpenDiff) => {
    setOpen((current) => (current !== undefined && sameDiff(current, target) ? undefined : target));
  }, []);
  return { status, diff, open, toggle };
}
