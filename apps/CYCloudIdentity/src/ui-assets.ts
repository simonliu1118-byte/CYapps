import { UI_ASSETS } from "./ui-assets.generated";

/**
 * Public, versioned, credential-free UI assets served to every CYID consumer at runtime.
 * No cookie is read or set and no authentication applies: the content is public source.
 */
const ROUTES: Record<string, { body: string; etag: string }> = {
  "/ui/account-menu/v1.js": UI_ASSETS.accountMenuV1,
  "/ui/side-nav/v1.js": UI_ASSETS.sideNavV1,
  "/ui/theme-switch/v1.js": UI_ASSETS.themeSwitchV1,
};

const ASSET_HEADERS = {
  "content-type": "text/javascript; charset=utf-8",
  // Short cache so fixes reach every consumer quickly; breaking changes use a new versioned path.
  "cache-control": "public, max-age=300",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
};

export function handleUiAsset(request: Request, pathname: string): Response | null {
  const asset = ROUTES[pathname];
  if (!asset) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-max-age": "86400",
        "cross-origin-resource-policy": "cross-origin",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD, OPTIONS", "access-control-allow-origin": "*" } });
  }
  const headers = { ...ASSET_HEADERS, etag: asset.etag };
  if (request.headers.get("if-none-match") === asset.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });
}
