export type NotificationRouteTarget =
  | { kind: "string"; href: string }
  | { kind: "object"; pathname: string; params: Record<string, string> };

export function resolveNotificationRouteTarget(
  rawData: Record<string, any> | undefined,
): NotificationRouteTarget | null;
