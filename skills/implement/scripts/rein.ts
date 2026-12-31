export const fullCheckEnv = () => ({
  ...process.env,
  REIN_FULL: "1",
  REIN_BASE: "HEAD",
});

export const recordingVariables = [
  "REIN_RECORD_DIR",
  "REIN_RECORD_TOP",
  "REIN_RECORD_TEST",
];
