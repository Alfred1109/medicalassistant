let draft = null;
let suppressedUntilCapture = false;

module.exports = {
  get() { return draft; },
  set(value) { if (!suppressedUntilCapture) draft = value || null; },
  clear() { draft = null; },
  clearForLogout() { draft = null; suppressedUntilCapture = true; },
  beginCaptureSession() { suppressedUntilCapture = false; },
  canPersist() { return !suppressedUntilCapture; },
};
