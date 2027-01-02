interface Bundles {
  player: string;
  hls: string;
}
export function buildBundles(): Promise<Bundles>;
export function renderModule(bundles: Bundles): string;
