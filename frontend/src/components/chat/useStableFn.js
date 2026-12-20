import React from 'react';

/**
 * MessageGroup and MessageRow are React.memo, and MessageGroup's header says what that
 * needs: memoised runs and stable callbacks.
 */
export function useStableFn(fn) {
  const ref = React.useRef(fn);
  React.useLayoutEffect(() => { ref.current = fn; });
  return React.useCallback((...args) => ref.current(...args), []);
}

export default useStableFn;
