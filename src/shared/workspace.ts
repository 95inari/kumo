const WORKSPACE_ID = /^[a-z0-9]{17}$/;

export const isWorkspaceId = (value: string): boolean => WORKSPACE_ID.test(value);

export const workspacePrefix = (id?: string | null) => id ? `/w/${id}` : "";

export function workspaceIdFromPath(path: string): string | null {
  const id = path.match(/^\/w\/([^/]+)(?:\/|$)/)?.[1];
  return id && isWorkspaceId(id) ? id : null;
}

export function localRedirect(path?: string | null): string {
  if (!path || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return "/";
  const url = new URL(path, "https://kumo.invalid");
  return url.pathname.startsWith("//") ? "/" : url.pathname + url.search + url.hash;
}
