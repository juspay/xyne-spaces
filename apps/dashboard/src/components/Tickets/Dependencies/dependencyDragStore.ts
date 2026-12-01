import { create } from 'zustand';

/** The ticket currently being dragged on a board, so columns can show whether it may enter them. */
export const useDependencyDragStore = create<{
  draggingId: string | null;
  setDraggingId: (id: string | null) => void;
}>(set => ({
  draggingId: null,
  setDraggingId: draggingId => set({ draggingId }),
}));
