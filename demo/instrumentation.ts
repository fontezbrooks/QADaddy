// Next.js calls register() once when the server starts. The work is Node-only, so it is
// imported only in the Node runtime, and skipped while `next build` runs.

export const register = async (): Promise<void> => {
  if (
    process.env.NEXT_RUNTIME !== "nodejs" ||
    process.env.NEXT_PHASE === "phase-production-build"
  ) {
    return;
  }
  const { prepareServer } = await import("./lib/auth");
  await prepareServer();
};
