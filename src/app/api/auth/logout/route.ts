import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { getSession, revokeCurrentSession } from "@/lib/auth/session";
import {
  assertSameOriginRequest,
  extractClientIp,
  handleApiError,
} from "@/lib/http/api-response";
import { recordAuditLog } from "@/services/audit.service";

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);

    try {
      const session = await getSession();
      if (session) {
        await recordAuditLog(db, {
          tenantId: session.tenantId,
          actorId: session.userId,
          actorNameSnapshot: session.name,
          actorRole: session.role,
          ipAddress: extractClientIp(request),
          userAgent: request.headers.get("user-agent"),
          action: "auth.logout",
          entityType: "user",
          entityId: session.userId,
          afterValue: {
            email: session.email,
            role: session.role,
          },
        });
      }
    } catch (error) {
      console.error("Failed to record logout audit log:", error);
    }

    await revokeCurrentSession();
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}