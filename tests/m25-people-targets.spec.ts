import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("People target lookup searches compact canonical records on demand", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "People target lookup uses one local disposable database.",
  );
  const requestId = () => crypto.randomUUID();
  const title = `M55f target ${requestId()}`;
  const libraryResponse = await request.post("/api/library", {
    data: { requestId: requestId(), text: title, context: "target excerpt" },
  });
  expect(libraryResponse.status()).toBe(201);
  const libraryItem = (await libraryResponse.json()).item as {
    id: string;
    version: number;
  };

  const projectResponse = await request.post("/api/projects", {
    data: { requestId: requestId(), name: `${title} project` },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as { id: string };
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: requestId(),
      title: `${title} quest`,
      projectId: project.id,
    },
  });
  expect(questResponse.status()).toBe(201);

  const searched = await request.get("/api/people/targets", {
    params: { kind: "library", q: title },
  });
  expect(searched.status()).toBe(200);
  const body = (await searched.json()) as {
    targets: Array<Record<string, unknown>>;
  };
  expect(body.targets).toEqual([
    expect.objectContaining({ id: libraryItem.id, title, kind: "library" }),
  ]);
  expect(body.targets[0]).not.toHaveProperty("body");
  expect(body.targets[0]).toHaveProperty("excerpt");

  const selected = await request.get("/api/people/targets", {
    params: { kind: "library", ids: libraryItem.id, q: "no match" },
  });
  expect(selected.status()).toBe(200);
  expect((await selected.json()).targets).toEqual([
    expect.objectContaining({
      id: libraryItem.id,
      version: libraryItem.version,
    }),
  ]);
});
