# Isolated preview and web search service

The preview service has two fixed operations: fetch a bounded text preview
from a saved public HTTPS URL, and search public web results through the fixed
Exa MCP endpoint. It does not accept a caller-selected search provider URL.
Search is used only by the worker when Field Glass is granted for a Review
summary. The worker sends the Review title only, stores the bounded result and
checksum in run history, and treats the result as untrusted text.

The service needs outbound HTTPS for its public page fetches and fixed search
provider. Keep it on the private app network; do not publish its port. The
service has no credentials. Search results are capped at five results by the
provider request and 8,000 characters before reaching the worker. Requests
time out after 12 seconds. The worker never gives OpenCode general network
access; OpenCode native tools remain denied.

Set `MOMENTUM_PREVIEW_URL=http://momentum-preview:8080` for both the web and
worker containers when they share the private app network.

Set `MOMENTUM_PREVIEW_HOSTS` to exact hostnames for URL previews. To allow any
public HTTPS host, explicitly set `MOMENTUM_PREVIEW_HOSTS=*`. Even in wildcard
mode, URL previews reject IP literals, credentials, sensitive query fields,
nonstandard ports, private or reserved DNS answers, unsafe redirects, files,
and bodies over 512 KiB. DNS is checked on every redirect and the connection
is pinned to the validated public address. HTTPS is required. Search requests
are separately sent only to `https://mcp.exa.ai/mcp`.

Run deterministic checks with `npm run test:previews`; they use synthetic
responses and make no live search or provider calls.
