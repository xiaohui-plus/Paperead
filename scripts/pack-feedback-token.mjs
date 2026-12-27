// Retired insecure build step. Do not accept or package any credential.
console.error("Feedback credentials must only be configured on the official server. See docs/feedback-relay.md.");
process.exitCode = 1;
