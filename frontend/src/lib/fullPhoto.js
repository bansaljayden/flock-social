/** What the photo viewer says when the full-size photo did not come. One that was taken down stays gone, so only the rest can be asked for again. */
export const photoFailure = (err, message) => (err && (err.status === 403 || err.status === 404)
  ? { error: "This photo isn't available anymore." }
  : { error: "Couldn't load the full photo.", retry: message });
