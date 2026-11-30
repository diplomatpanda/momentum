export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  void context;
  return Response.json(
    { error: "The Legacy source-copy API has been retired." },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
