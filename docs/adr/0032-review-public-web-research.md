# ADR 0032 — Bounded public web research for Review summaries

## Status

Accepted for the Review summary workflow.

## Decision

Momentum performs public web search in its isolated preview service when the
Movement companion has the Field Glass (`web_research`) grant and the selected
scope is exactly one Review item. The worker sends the item title only to a
fixed Exa MCP search endpoint. It stores the bounded result, query, provider,
and checksum in the run event history, then supplies the text to the chosen
OpenCode model as untrusted evidence. The assistant cites its Review source
normally and links claims based on web results. Search results never grant new
workspace access or permissions.

OpenCode agent and session tools remain denied. The assistant cannot fetch
arbitrary pages, browse in a browser, access a repository, execute a shell, or
write to external systems. The separate Review reader fetches a selected
public HTTPS URL through its existing bounded service; it rejects IP literals,
credentials, sensitive URL parameters, nonstandard ports, private or reserved
DNS answers, unsafe redirects, oversized content, and non-text pages. Setting
`MOMENTUM_PREVIEW_HOSTS=*` explicitly removes the hostname allowlist while
retaining those transport restrictions.

## Rationale

Enabling a native agent browser would bypass Momentum's scoped context and the
isolated fetch service. A Momentum-owned retrieval keeps Companion identity
and run records harness-independent, records the search evidence for review,
and needs no runner internet access or provider credentials. Search query
construction is deliberately limited to the Review title so note bodies and
page contents are not sent to the search provider.

The pinned OpenCode 1.19.3 source includes a search-only websearch tool backed
by Exa/Parallel, which established the compatible fixed Exa MCP request shape:
[OpenCode 1.19.3 websearch implementation](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/tool/websearch.ts)
and [its MCP transport](https://github.com/anomalyco/opencode/blob/v1.19.3/packages/opencode/src/tool/mcp-websearch.ts).
Momentum calls the bounded search endpoint from its own preview service rather
than enabling that model tool.

## Limitations

Search quality and availability depend on the external search provider. A
search outage blocks a Review run that has Field Glass enabled; it does not
silently claim web research occurred. Search results are untrusted and may be
incomplete or stale. The web app auto-loads one bounded text preview when a
linked Review item opens; it does not execute page scripts or extract images.
