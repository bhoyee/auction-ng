/**
 * Tries once more after a timeout. The home page refreshes in the background
 * while visitors keep the previous copy, so a short API stall should not end
 * the refresh (it logged "revalidating cache" errors on 16 and 23 Dec).
 */
export async function retryOnTimeout<T>(
  work: () => Promise<T>,
  pauseMs = 1000,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // fetch throws a DOMException named TimeoutError when its signal fires.
    const name =
      typeof error === 'object' && error && 'name' in error ? error.name : '';
    if (name !== 'TimeoutError') throw error;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    return work();
  }
}
