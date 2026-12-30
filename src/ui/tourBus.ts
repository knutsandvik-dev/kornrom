// Tiny event bus decoupling helpDialog and onboardingTour without circular static imports.
type OpenHelpFn = (initialSection?: string) => void;
type OpenTourFn = (onOpenHelp?: () => void, onOpenFeedback?: () => void) => void;

let openHelpHandler: OpenHelpFn | null = null;
let openTourHandler: OpenTourFn | null = null;

export function registerHelpDialog(fn: OpenHelpFn): void {
  openHelpHandler = fn;
}

export function registerOnboardingTour(fn: OpenTourFn): void {
  openTourHandler = fn;
}

export function requestOpenHelpDialog(initialSection = "start"): void {
  openHelpHandler?.(initialSection);
}

export function requestOpenOnboardingTour(onOpenHelp?: () => void, onOpenFeedback?: () => void): void {
  openTourHandler?.(onOpenHelp, onOpenFeedback);
}
