/**
 * Whether a GET that no route or static file answered should receive the dashboard's index.html.
 *
 * API, auth and socket paths must reach the JSON 404 instead. So must `/.well-known/`: those URLs are
 * read by programs (OAuth and MCP discovery, security.txt, app-link checks), and answering an unknown one
 * with a 200 HTML page makes a client parse the site as metadata instead of seeing "not published here".
 */
export function isSpaFallbackPath(requestPath: string): boolean {
  return !(requestPath.startsWith('/api/') || requestPath.startsWith('/auth/') || requestPath === '/ws'
    || requestPath.startsWith('/ws/') || requestPath === '/relay' || requestPath.startsWith('/.well-known/'));
}
