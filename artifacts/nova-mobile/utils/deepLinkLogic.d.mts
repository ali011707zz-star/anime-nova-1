export type DeepLinkRouteTarget =
  | {
      kind: "string";
      href: string;
    }
  | {
      kind: "object";
      pathname: string;
      params: Record<string, string>;
    };

export declare function resolveIncomingAppUrl(rawUrl: string | null | undefined): DeepLinkRouteTarget | null;
