import { workspaceIdFromPath, workspacePrefix } from "../../shared/workspace";

export const currentWorkspaceId = workspaceIdFromPath(location.pathname);
export const appBase = workspacePrefix(currentWorkspaceId);
export const appPath = (path: string) => appBase + path;
export const appUrl = (path: string) => location.origin + appPath(path);

export function routePath(path: string) {
  if (!appBase) return path;
  if (path === appBase) return "/";
  return path.startsWith(`${appBase}/`) ? path.slice(appBase.length) : path;
}
