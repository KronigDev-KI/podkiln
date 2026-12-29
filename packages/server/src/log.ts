/** For work that repeats every few seconds: logs a problem when it begins or changes, and when it ends. */
export function reporter(what: string): (error: Error | null) => void {
  let last: string | null = null;
  return (error) => {
    const message = error?.message ?? null;
    if (message === last) return;
    last = message;
    if (message === null) console.log(`${what} works again`);
    else console.error(`${what} failed: ${message}`);
  };
}
