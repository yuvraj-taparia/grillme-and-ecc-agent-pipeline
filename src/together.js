/**
 * Runs jobs side by side and waits for every one of them, even if one fails, so nothing is
 * still working after its result was given up on. Then throws the failure that matters most.
 */
export async function together(jobs) {
  const results = await Promise.allSettled(jobs);
  const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (failures.length) throw failures.find((e) => e.halt) ?? failures[0];
  return results.map((r) => r.value);
}
