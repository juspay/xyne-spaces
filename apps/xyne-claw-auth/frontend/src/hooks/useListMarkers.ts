import { useEffect, useMemo, useRef, useState } from "react";
import { isCurrentUser } from "../lib/identity";
import { openedMarkerText, openListMarkers } from "../lib/openListMarkers";
import {
  hasMarker,
  shownTask,
  shownTitle,
  taskMarkerRow,
  titleMarkerRow,
  type MarkerRow,
  type TaskRow,
  type TitleRow,
} from "../lib/listMarkers";

/** A title that isn't written yet is asked for once more, this long after the first answer. */
const REASK_TITLE_MS = 30_500;

/**
 * Opens what `rows` need in the background (lib/listMarkers.ts) and re-renders when the answers
 * are in; `pending` until then. `titleIds` not found the first time are asked for once more
 * after `REASK_TITLE_MS`. Read the opened text with `openedMarkerText`.
 */
function useOpenedMarkers(rows: readonly MarkerRow[], titleIds: readonly string[] = []): boolean {
  const key = useMemo(() => rows.map((r) => `${r.slug}/${r.conversationId}:${r.ids.join(",")}`).join("|"), [rows]);
  const [settled, setSettled] = useState<{ key: string } | null>(null);
  const [reask, setReask] = useState(0);
  const reasked = useRef(new Set<string>());
  const latest = useRef({ rows, titleIds });
  latest.current = { rows, titleIds };

  useEffect(() => {
    if (!key) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void openListMarkers(latest.current.rows).then(() => {
      if (!live) return;
      setSettled({ key });
      const late = latest.current.titleIds.filter((id) => openedMarkerText(id) === undefined && !reasked.current.has(id));
      if (late.length === 0) return;
      timer = setTimeout(() => {
        for (const id of late) reasked.current.add(id);
        setReask((n) => n + 1);
      }, REASK_TITLE_MS);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [key, reask]);

  return key !== "" && settled?.key !== key;
}

/**
 * `runs` with each task ready to show: a plain task unchanged, a marker task opened for this
 * browser. A task that isn't the real text (still opening, or one this browser can't open) has
 * `taskSealed` set, so a search can skip it and a retry that needs the text can be disabled.
 * Rows without markers are returned as they came.
 */
export function useRunTasks<T extends TaskRow>(runs: T[]): T[] {
  const rows = useMemo(() => runs.flatMap((r) => taskMarkerRow(r, isCurrentUser) ?? []), [runs]);
  const pending = useOpenedMarkers(rows);
  return useMemo(() => {
    if (!runs.some((r) => hasMarker(r.task))) return runs;
    return runs.map((run) => {
      if (typeof run.task !== "string" || !hasMarker(run.task)) return run;
      const shown = shownTask(run.task, openedMarkerText, pending && taskMarkerRow(run, isCurrentUser) !== undefined);
      return { ...run, task: shown.task, ...(shown.sealed ? { taskSealed: true } : {}) };
    });
    // `pending` flips when the answers arrive, which is when the opened text changes.
  }, [runs, pending]);
}

/** One run, as `useRunTasks` returns it. */
export function useRunTask<T extends TaskRow>(run: T | null | undefined): T | null {
  const one = useMemo(() => (run ? [run] : []), [run]);
  return useRunTasks(one)[0] ?? null;
}

/**
 * `conversations` with each title ready to show (lib/listMarkers.ts shownTitle): a plain title
 * unchanged; a marker title opened with its fallback, the fallback standing in until the title
 * is written.
 */
export function useConversationTitles<T extends TitleRow>(conversations: T[]): T[] {
  const needs = useMemo(() => conversations.flatMap((c) => titleMarkerRow(c) ?? []), [conversations]);
  const titleIds = useMemo(() => needs.flatMap((n) => (n.titleId ? [n.titleId] : [])), [needs]);
  const pending = useOpenedMarkers(needs, titleIds);
  // A re-asked title arrives without `pending` changing: the count of opened titles does.
  const opened = titleIds.filter((id) => openedMarkerText(id) !== undefined).length;
  return useMemo(() => {
    if (!conversations.some((c) => hasMarker(c.title))) return conversations;
    return conversations.map((c) => (hasMarker(c.title) ? { ...c, title: shownTitle(c, openedMarkerText, pending && titleMarkerRow(c) !== undefined) } : c));
  }, [conversations, pending, opened]);
}
