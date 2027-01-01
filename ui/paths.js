/** The file or folder that a piece of code in a report names, without a line number behind it, or null. */
export function pathIn(code) {
  const m = /^([a-z]:[\\/][^:*?"<>|\n]*)(?::\d+(?:[:-]\d+)?)?$/i.exec(code.trim());
  return m && m[1].trim();
}
