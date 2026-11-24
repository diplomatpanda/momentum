import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

function id() {
  return crypto.randomUUID();
}

function fixtureReady(
  baseURL: string | undefined,
  testInfo: { project: { name: string } },
) {
  return (
    testInfo.project.name === "desktop" &&
    isLocalTestTarget(baseURL) &&
    Boolean(process.env.DATABASE_URL) &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL &&
    process.env.MOMENTUM_WORKER_TEST === "1"
  );
}

async function createFixture(request: APIRequestContext) {
  const sentinel = `m25-contact-${id()}@example.test`;
  const personResponse = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Guide Person ${id()}`,
      organization: "Guide fixture",
      contactChannels: [{ kind: "email", value: sentinel }],
    },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as {
    id: string;
    version: number;
    displayName: string;
  };

  const sourceResponse = await request.post("/api/library", {
    data: {
      requestId: id(),
      text: `M25 explicit Library fact ${id()}`,
      context: "Guide acceptance fixture",
    },
  });
  expect(sourceResponse.status()).toBe(201);
  const source = (await sourceResponse.json()).item as {
    id: string;
    version: number;
  };

  const interactionResponse = await request.post(
    `/api/people/${person.id}/interactions`,
    {
      data: {
        requestId: id(),
        occurredAt: "2026-11-23T15:00:00.000Z",
        summary: "Initial explicit People summary",
        channel: "note",
      },
    },
  );
  expect(interactionResponse.status()).toBe(201);
  const interaction = (await interactionResponse.json()).interaction as {
    id: string;
    version: number;
  };

  return { person, source, interaction, sentinel };
}

function noStructuredContact(value: unknown, sentinel: string) {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(sentinel);
  expect(serialized).not.toContain("contactChannels");
  expect(serialized).not.toContain("relationships");
}

test("Guide People consent stays explicit through preview, stale rejection, and Mock dispatch", async ({
  baseURL,
  page,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );

  const fixture = await createFixture(request);
  const source = {
    kind: "library" as const,
    id: fixture.source.id,
    version: fixture.source.version,
  };
  const people = {
    personId: fixture.person.id,
    interactionIds: [fixture.interaction.id],
    followUpInteractionIds: [],
  };
  let access = (await (
    await request.get("/api/movement/guide/people-access")
  ).json()) as {
    enabled: boolean;
    agent: { version: number };
  };
  expect(access.enabled).toBe(false);

  const input = () => ({
    requestId: id(),
    question: "What should I remember from this selected person?",
    sources: [source],
    people,
  });

  try {
    const disabledPreviewResponse = await request.post(
      "/api/movement/guide/preflight",
      { data: input() },
    );
    expect(disabledPreviewResponse.status()).toBe(200);
    const disabledPreview = (await disabledPreviewResponse.json()).preflight;
    expect(disabledPreview.destination.available).toBe(false);
    expect(disabledPreview.peoplePermission).toMatchObject({ enabled: false });
    expect(disabledPreview.peopleContext).toBeTruthy();
    noStructuredContact(disabledPreview, fixture.sentinel);

    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto("/movement?mode=guide");
    await expect(page.getByRole("heading", { name: "Movement" })).toBeVisible();
    const accessCheckbox = page.getByRole("checkbox", {
      name: "Allow People access for Guide",
    });
    await expect(accessCheckbox).toBeVisible();
    await expect(accessCheckbox).not.toBeChecked();
    await expect(page.locator("#movement-person")).toBeDisabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);

    const enabledResponse = await request.patch(
      "/api/movement/guide/people-access",
      { data: { enabled: true, version: access.agent.version } },
    );
    expect(enabledResponse.ok()).toBeTruthy();
    access = (await enabledResponse.json()) as typeof access;
    expect(access.enabled).toBe(true);

    await page.reload();
    await expect(page.locator("#movement-person")).toBeEnabled();
    await page.locator("#movement-person").selectOption(fixture.person.id);
    await expect(
      page.getByText("Initial explicit People summary"),
    ).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: /Initial explicit People summary/ }),
    ).toBeVisible();

    const reviewedInput = input();
    const previewResponse = await request.post(
      "/api/movement/guide/preflight",
      { data: reviewedInput },
    );
    expect(previewResponse.status()).toBe(200);
    const preview = (await previewResponse.json()).preflight;
    expect(preview.destination.available).toBe(true);
    expect(preview.peoplePermission).toMatchObject({ enabled: true });
    expect(preview.peopleContext.person).toMatchObject({
      id: fixture.person.id,
      displayName: fixture.person.displayName,
    });
    expect(preview.peopleContext.interactions[0].body).toContain(
      "Initial explicit People summary",
    );
    expect(preview.scope.peopleContext).toEqual(preview.peopleContext);
    noStructuredContact(preview, fixture.sentinel);

    const edited = await request.patch(
      `/api/people/${fixture.person.id}/interactions/${fixture.interaction.id}`,
      {
        data: {
          version: fixture.interaction.version,
          summary: "Updated explicit People summary",
        },
      },
    );
    expect(edited.status()).toBe(200);
    const staleSubmit = await request.post("/api/movement/guide", {
      data: { ...reviewedInput, preflightFingerprint: preview.fingerprint },
    });
    expect(staleSubmit.status()).toBe(409);

    const currentInput = { ...reviewedInput, requestId: id() };
    const currentPreviewResponse = await request.post(
      "/api/movement/guide/preflight",
      { data: currentInput },
    );
    expect(currentPreviewResponse.status()).toBe(200);
    const currentPreview = (await currentPreviewResponse.json()).preflight;
    expect(currentPreview.peopleContext.interactions[0].body).toContain(
      "Updated explicit People summary",
    );
    noStructuredContact(currentPreview, fixture.sentinel);

    const inherited = await request.post("/api/movement/briefing/preflight", {
      data: {
        destination: "opencode",
        requestId: id(),
        question: "This must not inherit People context.",
        sources: [source],
        people,
      },
    });
    expect(inherited.status()).toBe(400);
    expect(await inherited.text()).toContain(
      "People context is available only to Movement Guide",
    );

    const submitted = await request.post("/api/movement/guide", {
      data: {
        ...currentInput,
        preflightFingerprint: currentPreview.fingerprint,
      },
    });
    expect(submitted.status()).toBe(201);
    const run = (await submitted.json()).run as { id: string };
    await expect
      .poll(
        async () => {
          const current = await (
            await request.get(`/api/runs/${run.id}`)
          ).json();
          const failedEvent = current.events?.find(
            (event: { type: string }) => event.type === "assistant_failed",
          );
          return {
            status: current.run.status,
            errorMessage:
              current.run.error ??
              current.run.errorMessage ??
              failedEvent?.payload?.reason,
          };
        },
        { timeout: 15_000 },
      )
      .toMatchObject({ status: "completed" });
    const detail = await (await request.get(`/api/runs/${run.id}`)).json();
    expect(detail.artifact.body).toContain("Updated explicit People summary");
    expect(detail.artifact.body).toContain("M25 explicit Library fact");
    expect(detail.request.peopleContext.interactions[0].body).toContain(
      "Updated explicit People summary",
    );
    noStructuredContact(detail, fixture.sentinel);
  } finally {
    const latest = (await (
      await request.get("/api/movement/guide/people-access")
    ).json()) as {
      enabled: boolean;
      agent: { version: number };
    };
    if (latest.enabled)
      await request.patch("/api/movement/guide/people-access", {
        data: { enabled: false, version: latest.agent.version },
      });
    const library = await request.get(`/api/library/${fixture.source.id}`);
    if (library.ok()) {
      const current = (await library.json()).item as { version: number };
      await request.patch(`/api/library/${fixture.source.id}`, {
        data: { version: current.version, status: "archived" },
      });
    }
  }
});
