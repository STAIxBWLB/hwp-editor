import { useEffect, useInsertionEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * False from the commit that removes the component, before any layout effect of that commit runs.
 * A component that Suspense hides stays mounted. React 18 skips the insertion cleanup of a component
 * that is removed while it is hidden, so there the passive cleanup marks it a moment later.
 */
export function useMounted(): Readonly<RefObject<boolean>> {
  const mounted = useRef(true);
  const track = () => {
    mounted.current = true;
    return () => { mounted.current = false; };
  };
  useInsertionEffect(track, []);
  useEffect(track, []);
  return mounted;
}
