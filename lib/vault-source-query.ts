export type VaultSourceQuery = {
  query: string;
  family: string;
  page: number;
};

export function readVaultSourceQuery(
  params: Pick<URLSearchParams, "get">,
): VaultSourceQuery {
  return normalizeVaultSourceQuery({
    query: params.get("q") ?? "",
    family: params.get("family") ?? "",
    page: Number(params.get("page") ?? "1"),
  });
}

function normalizeVaultSourceQuery({ query, family, page }: VaultSourceQuery) {
  return {
    query: query.trim().slice(0, 200),
    family: family.trim().slice(0, 64),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export function vaultSourceHref(path: string, context: VaultSourceQuery) {
  const { query, family, page } = normalizeVaultSourceQuery(context);
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (family) params.set("family", family);
  if (page > 1) params.set("page", String(page));
  return params.size ? `${path}?${params}` : path;
}
