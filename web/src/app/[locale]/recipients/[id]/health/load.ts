import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { APIError, authApi, recipientApi, workspaceApi, type Recipient } from "@/lib/api-client";

export interface HealthPageContext {
  workspaceId: string;
  role: "owner" | "caregiver" | "viewer";
  /** The signed-in user: "Anda" on their own chart points. */
  userId: string;
  recipient: Recipient;
  recipientName: string;
  timezone: string;
  /** "free" | "starter" | "pro"; "" when the workspace could not be read. */
  plan: string;
  /** Cookie header for server-side API calls. */
  forwarded: Record<string, string>;
}

/**
 * Shared start of the health subpages: session, role and recipient.
 * Redirects to login on 401 and back to the recipient page for viewers
 * (unless allowViewer: charts), for caregivers on an ownerOnly page, or for
 * a recipient that cannot be opened.
 * Returns "failed" when the API could not be
 * reached, so the page shows a load error instead of a misleading empty state.
 */
export async function loadHealthPage(
  locale: string,
  recipientId: string,
  options: { ownerOnly?: boolean; allowViewer?: boolean } = {}
): Promise<HealthPageContext | "failed"> {
  const forwarded = { Cookie: (await cookies()).toString() };
  let target: string | null = null;
  let result: HealthPageContext | "failed" = "failed";

  try {
    const me = await authApi.me(undefined, forwarded);
    const workspace = me.data?.workspaces.find((w) => w.active) ?? me.data?.workspaces[0] ?? null;
    if (!workspace) {
      target = `/${locale}/dashboard`;
    } else if (workspace.role !== "owner" && workspace.role !== "caregiver" && !(options.allowViewer && workspace.role === "viewer")) {
      // Viewers read charts only (PRD §6.12).
      target = `/${locale}/recipients/${recipientId}`;
    } else if (options.ownerOnly && workspace.role !== "owner") {
      // Doctor visits are the owner's alone (HRC-004).
      target = `/${locale}/recipients/${recipientId}?tab=health`;
    } else {
      const [recipientRes, wsRes] = await Promise.allSettled([
        recipientApi.get(workspace.id, recipientId, forwarded),
        workspaceApi.get(workspace.id, forwarded),
      ]);
      if (recipientRes.status === "rejected") throw recipientRes.reason;
      const recipient = recipientRes.value.data;
      if (!recipient) {
        target = `/${locale}/recipients/${recipientId}`;
      } else {
        result = {
          workspaceId: workspace.id,
          role: workspace.role as HealthPageContext["role"],
          userId: me.data?.user.id ?? "",
          recipient,
          recipientName: recipient.display_name?.trim() || recipient.full_name,
          timezone: (wsRes.status === "fulfilled" && wsRes.value.data?.timezone) || "Asia/Jakarta",
          plan: (wsRes.status === "fulfilled" && wsRes.value.data?.plan) || "",
          forwarded,
        };
      }
    }
  } catch (err) {
    if (err instanceof APIError && err.status === 401) target = `/${locale}/login`;
    else if (err instanceof APIError && (err.status === 403 || err.status === 404)) target = `/${locale}/recipients/${recipientId}`;
    else console.error("health page: load failed", err instanceof APIError ? err.code : err);
  }

  // redirect() throws NEXT_REDIRECT, so it runs outside the try.
  if (target) redirect(target);
  return result;
}

/** The API refused because the plan does not include the feature. */
export function isUpgradeRequired(reason: unknown): boolean {
  return reason instanceof APIError && reason.code === "upgrade_required";
}
