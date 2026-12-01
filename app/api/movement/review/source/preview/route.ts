export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  void request;
  return Response.json(
    { error: "Legacy source previews have been retired." },
    { status: 410 },
  );
}

export async function POST(request: Request) {
  void request;
  return Response.json(
    { error: "Legacy source previews have been retired." },
    { status: 410 },
  );
}
