import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

// Persisted player state must not leak between tests (resume position, playback
// rate, collapsed/expanded choice). Node-environment test files have no window.
beforeEach(() => {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.clear();
  document.title = "黑曜石电台";
});
