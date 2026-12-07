// The admin's rejection reason travels from the sign-in response to the
// "Ditolak" page in sessionStorage: never in the URL, and gone with the tab.
const KEY = "cl_rejection_reason";

export function saveRejectionReason(reason: string | undefined): void {
  try {
    if (reason) sessionStorage.setItem(KEY, reason);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private mode or blocked storage: the page just shows no reason.
  }
}

export function readRejectionReason(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}
