export declare function extrapolatePosition(input: {
  anchorPos: number;
  anchorAt: number;
  now: number;
  rate?: number;
  playing: boolean;
  ready: boolean;
  duration?: number;
}): number;
export declare function shouldReleasePendingSeek(input: {
  pos: number;
  target: number;
  playing: boolean;
  tolerance?: number;
}): boolean;
