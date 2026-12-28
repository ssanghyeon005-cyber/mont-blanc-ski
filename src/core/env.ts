export const IS_MOBILE =
  window.matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/** Let the browser paint (loader text) before continuing. */
export const yieldToUI = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 16));
