import React from 'react';

/* A component from a chunk, drawn the moment the chunk lands. React.lazy keeps one hidden until
   about 300 ms after its Suspense fallback painted; here `fallback` is ordinary output, so
   nothing is held. `load` is asked once, during the first render, as React.lazy asks. A chunk
   that fails goes to React.lazy after all, which hands the error to the boundary above. */
export default function WhenLoaded({ load, fallback = null, children }) {
  const [arriving] = React.useState(() => load().then((m) => m.default, () => React.lazy(load)));
  const [Loaded, setLoaded] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    arriving.then((Component) => { if (live) setLoaded(() => Component); });
    return () => { live = false; };
  }, [arriving]);
  return Loaded ? children(Loaded) : fallback;
}
