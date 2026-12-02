"use strict";

function evaluateLessonQuitGuard({
  lessonActive = false,
  forceQuitApproved = false,
  rendererQuitFlushed = false,
  testMode = false,
  promptForceQuit = null,
} = {}) {
  if (!lessonActive || forceQuitApproved || rendererQuitFlushed || testMode) {
    return { allowQuit: true, approveForceQuit: false };
  }
  const confirmed =
    typeof promptForceQuit === "function" ? Boolean(promptForceQuit()) : false;
  return {
    allowQuit: confirmed,
    approveForceQuit: confirmed,
  };
}

module.exports = { evaluateLessonQuitGuard };
