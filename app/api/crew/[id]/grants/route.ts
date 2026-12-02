const retired = () =>
  Response.json(
    { error: "Crew management is no longer available." },
    { status: 404 },
  );

export const GET = retired;
export const PATCH = retired;
