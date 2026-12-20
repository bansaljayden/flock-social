/** A read that was on its way when news of the same thing arrived may not hold it, so it is read
 *  again. Three reads at most. */
export async function readUntilQuiet(read, heard, reads = 3) {
  const before = heard();
  const data = await read();
  return reads > 1 && heard() !== before ? readUntilQuiet(read, heard, reads - 1) : data;
}
