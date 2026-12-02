const retired = () =>
  Response.json({ error: "Crew asset management is no longer available." }, { status: 404 });

export const GET = retired;
export const POST = retired;
export const PUT = retired;
