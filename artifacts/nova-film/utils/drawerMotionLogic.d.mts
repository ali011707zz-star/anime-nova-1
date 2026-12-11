export const DRAWER_SECTION_STAGGER_MS: number[];
export const DRAWER_OPEN_MS_TV: number;
export const DRAWER_CLOSE_MS_PHONE: number;
export const DRAWER_CLOSE_MS_TV: number;

export function computeDrawerWidth(windowWidth: number, tvMode: boolean): number;
export function getDrawerHiddenTranslateX(drawerWidth: number): number;
export function clampDrawerDragX(dx: number, drawerWidth: number): number;
export function computeDrawerBackdropOpacity(translateX: number, drawerWidth: number): number;
export function shouldCloseDrawerOnSwipe(params: {
  dx: number;
  vx: number;
  drawerWidth: number;
}): boolean;
export function shouldCaptureDrawerPan(params: {
  dx: number;
  dy: number;
  tvMode: boolean;
}): boolean;
export function computeRemainingCloseDuration(
  currentX: number,
  drawerWidth: number,
  tvMode: boolean,
): number;
