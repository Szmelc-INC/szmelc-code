// Polyfill for React's useEffectEvent on our custom react-reconciler host,
// whose dispatcher does not implement the hook. Same semantics as the real
// hook: returns a stable function identity that always calls the latest
// version of the callback.
import { useCallback, useRef } from 'react';

export function useEffectEvent<T extends (...args: never) => unknown>(callback: T): T {
  const ref = useRef<T>(callback);
  ref.current = callback;
  // Cast: ref always holds a T, and the wrapper accepts T's arguments.
  const stable = useCallback((...args: never[]) => ref.current(...args), []) as T;
  return stable;
}
