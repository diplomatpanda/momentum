import "server-only";

export async function withServerTiming(
  operation: "capture" | "search" | "assignment",
  request: () => Promise<Response>,
) {
  const start = performance.now();
  const response = await request();
  const durationMs = Math.round(performance.now() - start);
  response.headers.append("Server-Timing", `${operation};dur=${durationMs}`);
  if (process.env.MOMENTUM_PERF_LOG === "1")
    console.info(
      JSON.stringify({
        event: "workspace_request_timing",
        operation,
        status: response.status,
        durationMs,
      }),
    );
  return response;
}
