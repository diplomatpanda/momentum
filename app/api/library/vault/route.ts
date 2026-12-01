export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  void request;
  return Response.json(
    { error: "The Legacy source-copy API has been retired." },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
