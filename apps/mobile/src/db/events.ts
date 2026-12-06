import type { EntityName } from "sync-core";

type Listener = (entities: readonly EntityName[]) => void;

const listeners = new Set<Listener>();

export function subscribeDbChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitDbChanges(entities: readonly EntityName[]): void {
  for (const listener of listeners) {
    listener(entities);
  }
}
